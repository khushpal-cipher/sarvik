import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SLUG } from './brand.js';

const run = promisify(execFile);
const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/;
const memo = new Map(); // cwd -> {at, tags}

export function parseTags(h = '') {
  const tags = {};
  for (const kv of h.split(',').slice(0, 20)) {
    const i = kv.indexOf('=');
    if (i > 0) tags[kv.slice(0, i).trim().slice(0, 50)] = kv.slice(i + 1).trim().slice(0, 100);
  }
  return tags;
}

// Pure: tags readable from the branch name, last commit subject and origin URL.
export function fromGit({ branch = '', subject = '', remote = '' }) {
  const tags = {};
  if (branch && branch !== 'HEAD') tags.branch = branch;
  const ticket = TICKET.exec(branch)?.[0] ?? TICKET.exec(subject)?.[0];
  if (ticket) tags.ticket = ticket;
  const pr = /(?:^|\/)(?:pr|pull)[-/]?(\d+)/i.exec(branch)?.[1] ?? /#(\d+)\b/.exec(subject)?.[1];
  if (pr) tags.pr = pr;
  const gh = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote);
  if (gh) tags.repo = `${gh[1]}/${gh[2]}`;
  return tags;
}

const getJson = async (url, headers) => {
  if (process.env.KIF_OFFLINE === '1') return null; // offline: GitHub and Jira are never called; local git tags still work
  try {
    const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': SLUG, ...headers }, signal: AbortSignal.timeout(2000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};

async function autoTags(cwd) {
  const m = memo.get(cwd);
  if (m && Date.now() - m.at < 30_000) return m.tags;
  const git = args => run('git', ['-C', cwd, ...args], { timeout: 2000 }).then(r => r.stdout.trim(), () => '');
  const [branch, subject, remote] = await Promise.all([
    git(['rev-parse', '--abbrev-ref', 'HEAD']), git(['log', '-1', '--pretty=%s']), git(['remote', 'get-url', 'origin'])]);
  const tags = fromGit({ branch, subject, remote });

  if (tags.repo && tags.branch && !tags.pr) {
    const [o] = tags.repo.split('/'), tok = process.env.GITHUB_TOKEN;
    const prs = await getJson(`https://api.github.com/repos/${tags.repo}/pulls?head=${encodeURIComponent(`${o}:${tags.branch}`)}&state=all`,
      tok ? { authorization: `Bearer ${tok}` } : {});
    if (prs?.[0]?.number) tags.pr = String(prs[0].number);
  }
  const { JIRA_BASE_URL: jb, JIRA_EMAIL: je, JIRA_API_TOKEN: jt } = process.env;
  if (tags.ticket && jb && je && jt) {
    const issue = await getJson(`${jb.replace(/\/$/, '')}/rest/api/3/issue/${tags.ticket}?fields=parent`,
      { authorization: 'Basic ' + Buffer.from(`${je}:${jt}`).toString('base64') });
    if (issue?.fields?.parent?.key) tags.feature = issue.fields.parent.key; // the epic/parent is the feature
  }
  if (memo.size > 500) memo.clear(); // shortcut: crude bound on per-cwd memo; fine for a team gateway
  memo.set(cwd, { at: Date.now(), tags });
  return tags;
}

// Explicit x-kif-tags win over anything read from git, GitHub or Jira. Never throws.
export async function resolveTags({ headers = {}, cwd } = {}) {
  const explicit = parseTags(headers['x-kif-tags']);
  let auto = {};
  if (typeof cwd === 'string' && cwd) try { auto = await autoTags(cwd); } catch {}
  return { ...auto, ...explicit };
}
