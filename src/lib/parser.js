import * as acorn from 'acorn';
import { transform } from 'sucrase';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch', 'all', 'use']);
const ARRAY_ITER = new Set(['map', 'forEach', 'filter', 'some', 'every', 'find', 'findIndex', 'flatMap', 'reduce', 'reduceRight']);

export function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === 'string') walk(c, visit, node);
    } else if (v && typeof v.type === 'string') {
      walk(v, visit, node);
    }
  }
}

export function toJs(path, source) {
  if (/\.(ts|tsx|jsx|mts|cts)$/.test(path)) {
    const transforms = /\.(tsx|jsx)$/.test(path) ? ['typescript', 'jsx'] : ['typescript'];
    return transform(source, { transforms, disableESTransforms: true, keepUnusedImports: true }).code;
  }
  return source;
}

function parseProgram(code) {
  const opts = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, locations: true };
  try {
    return acorn.parse(code, { ...opts, sourceType: 'module' });
  } catch (e1) {
    return acorn.parse(code, { ...opts, sourceType: 'script' });
  }
}

function isPureInit(n) {
  if (!n) return false;
  switch (n.type) {
    case 'Literal':
      return true;
    case 'TemplateLiteral':
      return n.expressions.length === 0;
    case 'UnaryExpression':
      return isPureInit(n.argument);
    case 'ArrayExpression':
      return n.elements.every((e) => e && isPureInit(e));
    case 'ObjectExpression':
      return n.properties.every((p) => p.type === 'Property' && !p.computed && isPureInit(p.value));
    case 'NewExpression':
      return n.callee.type === 'Identifier' && ['Set', 'Map', 'RegExp'].includes(n.callee.name) && n.arguments.every(isPureInit);
    default:
      return false;
  }
}

function literalValue(n, consts) {
  if (!n) return undefined;
  if (n.type === 'Literal') return n.value;
  if (n.type === 'UnaryExpression' && n.operator === '-' && n.argument.type === 'Literal' && typeof n.argument.value === 'number') return -n.argument.value;
  if (n.type === 'Identifier' && consts && Object.prototype.hasOwnProperty.call(consts, n.name)) return consts[n.name];
  return undefined;
}

/** Returns { root, path } for a member chain rooted at an identifier. */
function memberPath(n, aliases) {
  const path = [];
  let cur = n;
  while (cur && cur.type === 'MemberExpression') {
    if (!cur.computed && cur.property.type === 'Identifier') path.unshift(cur.property.name);
    else if (cur.computed && cur.property.type === 'Literal') path.unshift(typeof cur.property.value === 'number' ? '[]' : String(cur.property.value));
    else return null;
    cur = cur.object;
  }
  if (cur && cur.type === 'ChainExpression') return memberPath(cur.expression, aliases);
  if (!cur || cur.type !== 'Identifier') return null;
  const alias = aliases && aliases[cur.name];
  if (alias) return { root: alias.root, path: [...alias.path, ...path] };
  return { root: cur.name, path };
}

function isRejectionBlock(n, src) {
  let rejects = false;
  walk(n, (x) => {
    if (x.type === 'ThrowStatement') rejects = true;
    if (x.type === 'ReturnStatement' && x.argument) {
      const a = x.argument;
      if (a.type === 'Literal' && (a.value === false || a.value === null)) rejects = true;
      if (a.type === 'ObjectExpression') {
        for (const p of a.properties) {
          if (p.type !== 'Property' || p.key.type !== 'Identifier') continue;
          const k = p.key.name;
          if (/^(error|errors|err|message)$/i.test(k)) rejects = true;
          if (/^(valid|ok|success|isValid|allowed)$/i.test(k) && p.value.type === 'Literal' && p.value.value === false) rejects = true;
        }
      }
      if (a.type === 'NewExpression' && /Error/.test(a.callee.name || '')) rejects = true;
    }
    if (x.type === 'CallExpression') {
      const text = src.slice(x.start, Math.min(x.end, x.start + 80));
      if (/\bres(ponse)?\s*\.\s*(status|sendStatus)\s*\(\s*[45]\d\d/.test(text)) rejects = true;
      if (/\bres(ponse)?\s*\.\s*status\s*\(\s*(400|401|403|404|409|422|429|500)/.test(text)) rejects = true;
      if (x.callee.type === 'Identifier' && x.callee.name === 'next' && x.arguments.length > 0) rejects = true;
    }
  });
  return rejects;
}

function paramInfo(p) {
  if (p.type === 'Identifier') return { name: p.name };
  if (p.type === 'AssignmentPattern') {
    const inner = paramInfo(p.left);
    inner.hasDefault = true;
    return inner;
  }
  if (p.type === 'RestElement') return { name: '...' + (p.argument.name || 'rest'), rest: true };
  if (p.type === 'ObjectPattern') {
    const props = p.properties.filter((x) => x.type === 'Property' && x.key.type === 'Identifier').map((x) => x.key.name);
    return { name: '{' + props.join(',') + '}', destructured: true, props };
  }
  return { name: '_arg' };
}

function analyseFunction(fnNode, code, consts, params) {
  const bodySrc = code.slice(fnNode.start, fnNode.end);
  const paramNames = params.filter((p) => !p.destructured).map((p) => p.name);
  const aliases = {};
  const accessed = new Set();
  const guards = [];
  const calls = new Set();
  const callSites = [];
  const returns = new Set();
  let throws = false;
  let usesAwait = false;

  params.forEach((p) => {
    if (p.destructured) for (const k of p.props) accessed.add(`#${p.name}|${k}`);
  });

  const rootParam = (r) => paramNames.includes(r);

  // aliases from for..of loops and array iteration callbacks
  walk(fnNode.body, (n) => {
    if (n.type === 'ForOfStatement' && n.left.type === 'VariableDeclaration' && n.left.declarations[0].id.type === 'Identifier') {
      const mp = memberPath(n.right, aliases);
      if (mp && rootParam(mp.root)) aliases[n.left.declarations[0].id.name] = { root: mp.root, path: [...mp.path, '[]'] };
    }
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.property.type === 'Identifier' && ARRAY_ITER.has(n.callee.property.name)) {
      const mp = memberPath(n.callee.object, aliases);
      const cb = n.arguments[0];
      if (mp && rootParam(mp.root) && cb && (cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression')) {
        const idx = /^reduce/.test(n.callee.property.name) ? 1 : 0;
        const prm = cb.params[idx];
        if (prm && prm.type === 'Identifier') aliases[prm.name] = { root: mp.root, path: [...mp.path, '[]'] };
      }
    }
    if (n.type === 'VariableDeclarator' && n.init && n.id.type === 'ObjectPattern') {
      const mp = memberPath(n.init, aliases);
      const rootId = n.init.type === 'Identifier' ? { root: aliases[n.init.name]?.root || n.init.name, path: aliases[n.init.name]?.path || [] } : mp;
      if (rootId && rootParam(rootId.root)) {
        for (const pr of n.id.properties) {
          if (pr.type === 'Property' && pr.key.type === 'Identifier') {
            accessed.add([rootId.root, ...rootId.path, pr.key.name].join('|'));
            if (pr.value.type === 'Identifier') aliases[pr.value.name] = { root: rootId.root, path: [...rootId.path, pr.key.name] };
          }
        }
      }
    }
    if (n.type === 'VariableDeclarator' && n.init && n.id.type === 'Identifier') {
      const mp = n.init.type === 'MemberExpression' ? memberPath(n.init, aliases) : null;
      if (mp && rootParam(mp.root) && mp.path.length) aliases[n.id.name] = mp;
    }
  });

  walk(fnNode.body, (n, parent) => {
    if (n.type === 'AwaitExpression') usesAwait = true;
    if (n.type === 'ThrowStatement') throws = true;
    if (n.type === 'ReturnStatement' && n.argument) {
      const a = n.argument;
      if (a.type === 'ObjectExpression') returns.add('object');
      else if (a.type === 'ArrayExpression') returns.add('array');
      else if (a.type === 'Literal') returns.add(a.value === null ? 'null' : typeof a.value);
      else if (a.type === 'TemplateLiteral') returns.add('string');
      else if (a.type === 'BinaryExpression' || a.type === 'LogicalExpression') returns.add('value');
      else if (a.type === 'Identifier' && a.name === 'undefined') returns.add('undefined');
      else returns.add('value'); // identifiers, member access, calls, await, conditionals, new …
    }
    if (n.type === 'CallExpression') {
      const c = n.callee;
      if (c.type === 'Identifier') {
        calls.add(c.name);
        callSites.push({
          name: c.name,
          args: n.arguments.map((a) => {
            if (a.type !== 'Identifier' && a.type !== 'MemberExpression') return null;
            const mp = memberPath(a, aliases);
            return mp && rootParam(mp.root) ? mp : null;
          })
        });
      }
      else if (c.type === 'MemberExpression') {
        const mp = memberPath(c, null);
        if (mp) calls.add([mp.root, ...mp.path].join('.'));
        if (!c.computed && c.property.type === 'Identifier') calls.add('.' + c.property.name);
        if (c.object.type === 'ThisExpression' && !c.computed && c.property.type === 'Identifier') calls.add('this.' + c.property.name);
      }
    }
    if (n.type === 'MemberExpression' && !(parent && parent.type === 'MemberExpression' && parent.object === n)) {
      const mp = memberPath(n, aliases);
      if (mp && rootParam(mp.root)) accessed.add([mp.root, ...mp.path].join('|'));
    }
    if (n.type === 'Identifier' && parent && parent.type !== 'MemberExpression' && rootParam(n.name)) {
      accessed.add(n.name);
    }
    if (n.type === 'IfStatement') {
      const rej = isRejectionBlock(n.consequent, code);
      if (rej) collectAtoms(n.test, code, consts, aliases, rootParam, guards);
    }
    if (n.type === 'ConditionalExpression' || n.type === 'LogicalExpression') {
      // `x || throw` patterns are rare in JS; skip
    }
  });

  // expression-bodied arrow functions return their expression
  if (fnNode.body && fnNode.body.type !== 'BlockStatement') returns.add('value');

  const accessedPaths = [];
  for (const a of accessed) {
    if (a.startsWith('#')) {
      const [p, k] = a.slice(1).split('|');
      accessedPaths.push({ root: '#' + p, path: [k] });
    } else {
      const parts = a.split('|');
      accessedPaths.push({ root: parts[0], path: parts.slice(1) });
    }
  }
  void bodySrc;
  return { accessed: accessedPaths, guards, calls: [...calls], callSites, returns: [...returns], throws, isAsync: !!fnNode.async || usesAwait };
}

function flattenAtoms(n, out) {
  if (n.type === 'LogicalExpression') {
    flattenAtoms(n.left, out);
    flattenAtoms(n.right, out);
  } else out.push(n);
}

function collectAtoms(test, code, consts, aliases, rootParam, guards) {
  const atoms = [];
  flattenAtoms(test, atoms);
  for (const a of atoms) {
    if (a.type === 'UnaryExpression' && a.operator === '!') {
      const mp = a.argument.type === 'Identifier' || a.argument.type === 'MemberExpression' ? memberPath(a.argument, aliases) : null;
      if (mp && rootParam(mp.root)) guards.push({ root: mp.root, path: mp.path, op: 'falsy' });
      continue;
    }
    if (a.type === 'BinaryExpression') {
      let left = a.left;
      let right = a.right;
      let op = a.operator;
      const flip = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
      if (literalValue(left, consts) !== undefined && literalValue(right, consts) === undefined) {
        [left, right] = [right, left];
        op = flip[op] || op;
      }
      if (left.type === 'UnaryExpression' && left.operator === 'typeof') {
        const mp = memberPath(left.argument, aliases);
        const v = literalValue(right, consts);
        if (mp && rootParam(mp.root) && typeof v === 'string') guards.push({ root: mp.root, path: mp.path, op: 'typeof' + op, value: v });
        continue;
      }
      const v = literalValue(right, consts);
      const mp = left.type === 'Identifier' || left.type === 'MemberExpression' ? memberPath(left, aliases) : null;
      if (mp && rootParam(mp.root) && v !== undefined && ['<', '<=', '>', '>=', '===', '==', '!==', '!='].includes(op)) {
        guards.push({ root: mp.root, path: mp.path, op, value: v });
      }
    }
  }
}

/** Parses a source file into functions, imports, consts and route registrations. */
export function parseFile(path, source) {
  const result = { path, ok: false, functions: [], imports: [], consts: [], stubNames: [], classes: {}, error: null };
  let code;
  let ast;
  try {
    code = toJs(path, source);
    ast = parseProgram(code);
  } catch (e) {
    result.error = String(e.message || e);
    return result;
  }
  result.ok = true;

  const constValues = {};
  const exported = new Set();
  const topLevel = ast.body;

  // pass 1: consts, imports, exports
  for (const stmt of topLevel) {
    let node = stmt;
    if (node.type === 'ExportNamedDeclaration' && node.declaration) node = node.declaration;
    if (node.type === 'ImportDeclaration') {
      for (const sp of node.specifiers) {
        const imported = sp.type === 'ImportSpecifier' ? sp.imported.name || sp.imported.value : sp.type === 'ImportDefaultSpecifier' ? 'default' : '*';
        result.imports.push({ local: sp.local.name, source: node.source.value, imported });
      }
      continue;
    }
    if (node.type === 'VariableDeclaration') {
      for (const d of node.declarations) {
        const reqInfo = requireInfo(d);
        if (reqInfo) {
          result.imports.push(...reqInfo);
          continue;
        }
        if (d.id.type === 'Identifier' && d.init && d.init.type === 'Literal') constValues[d.id.name] = d.init.value;
        if (d.id.type === 'Identifier' && d.init && d.init.type === 'UnaryExpression' && d.init.argument.type === 'Literal') constValues[d.id.name] = literalValue(d.init);
      }
    }
    if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.declaration) {
        if (stmt.declaration.type === 'FunctionDeclaration' || stmt.declaration.type === 'ClassDeclaration') exported.add(stmt.declaration.id.name);
        if (stmt.declaration.type === 'VariableDeclaration') stmt.declaration.declarations.forEach((d) => d.id.type === 'Identifier' && exported.add(d.id.name));
      }
      for (const sp of stmt.specifiers || []) exported.add(sp.local.name);
    }
    if (stmt.type === 'ExportDefaultDeclaration') {
      if (stmt.declaration.type === 'Identifier') exported.add(stmt.declaration.name);
      else if (stmt.declaration.id) exported.add(stmt.declaration.id.name);
    }
    if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'AssignmentExpression') {
      const l = code.slice(stmt.expression.left.start, stmt.expression.left.end);
      if (/^module\.exports$/.test(l) && stmt.expression.right.type === 'ObjectExpression') {
        for (const p of stmt.expression.right.properties) if (p.type === 'Property' && p.key.type === 'Identifier') exported.add(p.key.name);
      } else if (/^(module\.)?exports\.(\w+)$/.test(l)) exported.add(l.split('.').pop());
    }
  }

  const addFunction = (name, node, declText, extra = {}) => {
    const params = node.params.map(paramInfo);
    const info = analyseFunction(node, code, constValues, params);
    result.functions.push({
      id: `${path}::${name}`,
      name,
      file: path,
      line: node.loc.start.line,
      exported: exported.has(name) || exported.has(extra.className || ''),
      params,
      decl: declText,
      kind: extra.kind || 'function',
      ...extra,
      ...info
    });
  };

  // pass 2: functions, classes, routes, impure top-level bindings
  let routeCounter = 0;
  let memberCounter = 0;
  for (const stmt of topLevel) {
    let node = stmt;
    if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') && node.declaration) node = node.declaration;
    if (node.type === 'FunctionDeclaration' && node.id) {
      addFunction(node.id.name, node, code.slice(node.start, node.end));
    } else if (node.type === 'VariableDeclaration') {
      const impure = [];
      for (const d of node.declarations) {
        if (requireInfo(d)) continue;
        if (d.id.type === 'Identifier' && d.init && (d.init.type === 'ArrowFunctionExpression' || d.init.type === 'FunctionExpression')) {
          const text = code.slice(node.start, node.end).replace(/^(const|var)\s/, 'let ');
          addFunction(d.id.name, d.init, text);
        } else if (d.init && !isPureInit(d.init)) {
          collectBindingNames(d.id, impure);
        }
      }
      const allPure = node.declarations.every((d) => requireInfo(d) || (d.init && isPureInit(d.init)));
      if (allPure && !node.declarations.every((d) => requireInfo(d))) result.consts.push(code.slice(node.start, node.end));
      result.stubNames.push(...impure);
    } else if (node.type === 'ClassDeclaration' && node.id) {
      const cname = node.id.name;
      result.classes[cname] = code.slice(node.start, node.end);
      for (const m of node.body.body) {
        if (m.type === 'MethodDefinition' && m.key.type === 'Identifier' && m.kind === 'method') {
          addFunction(`${cname}.${m.key.name}`, m.value, code.slice(m.start, m.end), { kind: 'method', className: cname, methodName: m.key.name, isStatic: m.static, exported: exported.has(cname) });
        }
      }
    } else if (stmt.type === 'ExpressionStatement') {
      const ex = stmt.expression;
      // exports.foo = function () {}, Foo.prototype.bar = function () {}, app.handle = function () {}
      if (ex.type === 'AssignmentExpression' && ex.operator === '=' && (ex.right.type === 'FunctionExpression' || ex.right.type === 'ArrowFunctionExpression') && ex.left.type === 'MemberExpression' && !ex.left.computed && ex.left.property.type === 'Identifier') {
        const prop = ex.left.property.name;
        const objText = code.slice(ex.left.object.start, ex.left.object.end);
        const isExports = /^(module\.)?exports$/.test(objText);
        if (/^[\w$.]+$/.test(objText)) {
          memberCounter += 1;
          const implName = `__m${memberCounter}_${prop}`;
          const name = isExports ? prop : `${objText.replace(/\.prototype$/, '')}.${prop}`;
          addFunction(name, ex.right, `let ${implName} = ${code.slice(ex.right.start, ex.right.end)};`, { implName, exported: true });
        }
      } else registerRoutes(ex);
    }
  }

  function registerRoutes(expr) {
    walk(expr, (n) => {
      if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.property.type !== 'Identifier') return;
      const method = n.callee.property.name;
      if (!HTTP_METHODS.has(method) || method === 'use') return;
      const first = n.arguments[0];
      if (!first || first.type !== 'Literal' || typeof first.value !== 'string') return;
      const handlers = n.arguments.slice(1);
      if (!handlers.length) return;
      const last = handlers[handlers.length - 1];
      const routeLabel = `${method.toUpperCase()} ${first.value}`;
      if (last.type === 'Identifier') {
        result.routes = result.routes || [];
        result.routes.push({ method: method.toUpperCase(), path: first.value, handler: last.name, middlewares: handlers.slice(0, -1).filter((h) => h.type === 'Identifier').map((h) => h.name) });
      } else if (last.type === 'ArrowFunctionExpression' || last.type === 'FunctionExpression') {
        routeCounter += 1;
        const name = routeLabel;
        const declText = `let __route${routeCounter} = ${code.slice(last.start, last.end)};`;
        addFunction(name, last, declText, { kind: 'route', routeInfo: { method: method.toUpperCase(), path: first.value }, implName: `__route${routeCounter}`, exported: true });
      }
    });
  }

  // mark route handlers
  for (const r of result.routes || []) {
    const f = result.functions.find((x) => x.name === r.handler);
    if (f) {
      f.kind = 'route';
      f.routeInfo = { method: r.method, path: r.path };
      f.middlewares = r.middlewares;
    }
  }
  // express-style handlers (req,res) are routes even if registered elsewhere
  for (const f of result.functions) {
    const names = f.params.map((p) => p.name);
    if (f.kind === 'function' && names.length >= 2 && /^(req|request)$/.test(names[0]) && /^(res|response)$/.test(names[1])) f.kind = 'route';
  }

  result.constValues = constValues;
  return result;
}

function collectBindingNames(id, out) {
  if (id.type === 'Identifier') out.push(id.name);
  else if (id.type === 'ObjectPattern') id.properties.forEach((p) => collectBindingNames(p.value || p.argument, out));
  else if (id.type === 'ArrayPattern') id.elements.forEach((e) => e && collectBindingNames(e, out));
}

function requireInfo(d) {
  const init = d.init;
  if (!init) return null;
  let call = init;
  if (call.type === 'AwaitExpression') call = call.argument;
  if (call.type === 'MemberExpression') call = call.object;
  if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'require') return null;
  const arg = call.arguments[0];
  if (!arg || arg.type !== 'Literal') return null;
  const source = arg.value;
  const out = [];
  if (d.id.type === 'Identifier') out.push({ local: d.id.name, source, imported: init.type === 'MemberExpression' && init.property.name ? init.property.name : 'default' });
  else if (d.id.type === 'ObjectPattern') {
    for (const p of d.id.properties) {
      if (p.type === 'Property' && p.key.type === 'Identifier' && p.value.type === 'Identifier') out.push({ local: p.value.name, source, imported: p.key.name });
    }
  }
  return out;
}
