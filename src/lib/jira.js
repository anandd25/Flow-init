import api, { route } from '@forge/api';

function adfToText(node, out = []) {
  if (!node) return out;
  if (node.type === 'text') out.push(node.text || '');
  else if (node.type === 'hardBreak') out.push('\n');
  if (Array.isArray(node.content)) {
    node.content.forEach((c) => adfToText(c, out));
    if (['paragraph', 'listItem', 'heading', 'tableRow', 'codeBlock'].includes(node.type)) out.push('\n');
  }
  return out;
}

const MODAL = /\b(must|should|shall|cannot|can't|never|only|at least|at most|no more than|reject|require|required|exceed|expire|negative|valid|not be allowed|prevent)\b/i;

/** Pulls requirement-like sentences from a Jira issue (summary + description). */
export async function getIssueRequirements(issueKey) {
  if (!issueKey || issueKey === 'global') return { summary: null, requirements: [] };
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`);
    if (!res.ok) return { summary: null, requirements: [] };
    const data = await res.json();
    const text = adfToText(data.fields?.description).join('');
    const lines = text
      .split(/\n+/)
      .map((l) => l.replace(/^[\s\-*•\d.)]+/, '').trim())
      .filter((l) => l.length >= 12 && l.length <= 260);
    const modal = lines.filter((l) => MODAL.test(l));
    return { summary: data.fields?.summary || null, requirements: (modal.length ? modal : lines).slice(0, 10) };
  } catch (e) {
    return { summary: null, requirements: [] };
  }
}

export async function addIssueComment(issueKey, adfBody) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: adfBody })
  });
  if (!res.ok) throw new Error(`Jira comment failed (${res.status})`);
  return true;
}

export function textPara(text, marks) {
  return { type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] };
}

export function bullets(items) {
  return { type: 'bulletList', content: items.map((t) => ({ type: 'listItem', content: [textPara(t)] })) };
}
