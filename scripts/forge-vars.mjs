// Copies the keys from .env into encrypted Forge variables (development environment) without printing them.
// Usage: node scripts/forge-vars.mjs [environment]
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const env = process.argv[2] || 'development';
if (!fs.existsSync('.env')) {
  console.log('No .env file found.');
  process.exit(1);
}
const vals = {};
for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m && m[2] && !line.trim().startsWith('#')) vals[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
let failed = 0;
for (const key of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'GITHUB_TOKEN', 'GROQ_MODEL', 'GEMINI_MODEL']) {
  if (!vals[key]) continue;
  const secret = /KEY|TOKEN/.test(key);
  const args = ['variables', 'set', '-e', env, ...(secret ? ['--encrypt'] : []), key, vals[key]];
  const r = spawnSync('forge', args, { shell: true, encoding: 'utf8' });
  const ok = r.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'set ' : 'FAIL'} ${key}${secret ? ' (encrypted)' : ''}${ok ? '' : ': ' + (r.stderr || r.stdout).split('\n').filter((l) => /error/i.test(l)).join(' ').replace(vals[key], '***')}`);
}
process.exit(failed ? 1 : 0);
