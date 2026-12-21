import { fetch as forgeFetch } from '@forge/api';
import { POLYGLOT_EXTENSIONS } from './polyglot.js';

// Local dev server (CONTEXTFLOW_DEV) runs outside Forge, where only Node's own fetch works.
const fetch = (...a) => (process.env.CONTEXTFLOW_DEV ? globalThis.fetch(...a) : forgeFetch(...a));

const SRC_EXT = new RegExp(`\\.(js|mjs|cjs|jsx|ts|tsx|mts|cts|${POLYGLOT_EXTENSIONS.join('|')})$`, 'i');
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|target|bin|obj|coverage|vendor|venv|\.venv|env|site-packages|__pycache__|\.next|\.git|\.gradle|\.idea|__tests__|__mocks__|tests?|spec|specs|testdata|e2e|cypress|storybook|docs?|examples?|samples?|migrations?|public|static|assets|third_party|generated|gen)(\/|$)/i;
const SKIP_FILE = /(\.(test|spec|stories|min|d)\.[a-z]+$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|(Test|Tests|Spec)\.(java|kt|cs|scala|swift)$|_spec\.rb$|(^|\/)(setup|conftest|manage|wsgi|asgi)\.py$|\.pb\.go$|_pb2\.py$|(^|\/)(webpack|vite|rollup|jest|babel|eslint|prettier|tailwind|postcss|next|nuxt|gulpfile|gruntfile)[^/]*\.(js|ts|mjs|cjs)$|\.config\.(js|ts|mjs|cjs)$)/i;
const MAX_FILES = 40;
const MAX_FILE_BYTES = 60000;

export function parseRepoUrl(input) {
  const raw = String(input || '').trim().replace(/\.git$/, '');
  const m = raw.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)(?:\/tree\/([^/\s#?]+)(?:\/(.+?))?)?\/?$/i) || raw.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) throw new Error('Enter a GitHub URL like https://github.com/owner/repo or owner/repo');
  return { owner: m[1], repo: m[2], branch: m[3] || null, path: (m[4] || '').replace(/\/$/, '') };
}

async function gh(url, token) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'contextflow-canvas' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (res.status === 404) throw new Error('Repository or branch not found (private repositories need a GITHUB_TOKEN)');
  if (res.status === 403 || res.status === 429) throw new Error('GitHub API rate limit reached. Set a GITHUB_TOKEN variable or try again later.');
  if (!res.ok) throw new Error(`GitHub API error ${res.status}`);
  return res.json();
}

function rank(path) {
  let s = 0;
  if (/(^|\/)src\//.test(path)) s += 3;
  if (/(route|controller|handler|service|api|server|app|index|main|adapter|repo|model|util|lib|views?|core|domain|internal|pkg|cmd)/i.test(path)) s += 2;
  if (/(^|\/)(app|src|lib|internal|pkg|cmd)\//.test(path)) s += 1;
  s -= path.split('/').length * 0.3;
  return s;
}

export async function fetchRepoFiles({ repoUrl, branch, token }) {
  const { owner, repo, branch: urlBranch, path: prefix } = parseRepoUrl(repoUrl);
  let ref = branch || urlBranch;
  if (!ref) {
    const info = await gh(`https://api.github.com/repos/${owner}/${repo}`, token);
    ref = info.default_branch;
  }
  const tree = await gh(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, token);
  const candidates = (tree.tree || [])
    .filter((n) => n.type === 'blob' && SRC_EXT.test(n.path) && !SKIP_DIR.test(n.path) && !SKIP_FILE.test(n.path) && (!n.size || n.size <= MAX_FILE_BYTES))
    .filter((n) => !prefix || n.path.startsWith(prefix + '/'))
    .sort((a, b) => rank(b.path) - rank(a.path))
    .slice(0, MAX_FILES);
  if (!candidates.length) throw new Error('No supported source files found in that repository (JS, TS, Python, Go, Java, Kotlin, C#, Ruby, PHP, Rust, Swift, Scala, C/C++, Dart, Lua, Elixir).');

  const files = [];
  const queue = [...candidates];
  const worker = async () => {
    while (queue.length) {
      const n = queue.shift();
      const url = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${n.path.split('/').map(encodeURIComponent).join('/')}`;
      try {
        const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        if (res.ok) files.push({ path: n.path, content: await res.text() });
      } catch (e) {
        // skip files that fail to download
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, owner, repo, branch: ref, truncated: (tree.tree || []).length >= 100000 || tree.truncated === true, candidates: candidates.length };
}
