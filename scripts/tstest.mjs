// Verifies TypeScript sources are parsed and executed (types stripped by sucrase).
import { buildGraph } from '../src/lib/graph.js';
import { runBlock } from '../src/lib/sandbox.js';

const src = `import type { X } from './x';
interface Opt { n: number }
export function add(a: number, b: number, o?: Opt): number {
  if (a < 0) throw new Error('neg');
  return a + b;
}
export const mul = async (a: number, b: number): Promise<number> => add(a, b) * 2;
`;
const g = buildGraph([{ path: 'src/a.ts', content: src }]);
console.log(JSON.stringify(g.stats), g.parseErrors, g.blocks.map((b) => `${b.name}(${b.params})`).join(' '));
const add = g.blocks.find((b) => b.name === 'add');
const mul = g.blocks.find((b) => b.name === 'mul');
const r1 = await runBlock(g, add.id, { args: [1, 2] });
const r2 = await runBlock(g, add.id, { args: [-1, 2] });
const r3 = await runBlock(g, mul.id, { args: [3, 4], mode: 'integrated' });
console.log(r1.outcome, r1.value, '|', r2.outcome, r2.error?.message, '|', r3.outcome, r3.value, r3.calls.map((c) => c.target));

const nest = `import { Controller, Get } from '@nestjs/common';
@Controller()
export class AppController {
  @Get()
  hello(): string { return 'hi'; }
}
export function helper(x: number) { return x * 2; }
`;
const g2 = buildGraph([{ path: 'src/app.controller.ts', content: nest }]);
console.log('decorated file ->', JSON.stringify(g2.stats), g2.blocks.map((b) => `${b.name}[${b.execution}${b.route ? ' ' + b.route.method + ' ' + b.route.path : ''}]`).join(' '));
if (!g2.blocks.some((b) => b.name === 'AppController.hello' && b.execution === 'simulated') || !g2.blocks.some((b) => b.name === 'helper')) {
  console.log('FAIL decorated TS fallback');
  process.exitCode = 1;
} else console.log('OK   decorated TS falls back to text extraction (simulated)');

