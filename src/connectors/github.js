import { resolveTags } from '../tagging.js';

// Uses the repo and PR tagging.js already resolves (public repos need no token; GITHUB_TOKEN when set).
// connected = the directory has a GitHub remote. Never throws.
export async function githubStatus(cwd = process.cwd()) {
  const t = await resolveTags({ cwd });
  return { connected: !!t.repo, repo: t.repo ?? null, pr: t.pr ?? null, branch: t.branch ?? null };
}
