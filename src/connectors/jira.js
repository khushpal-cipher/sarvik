import { resolveTags } from '../tagging.js';

// connected = JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN are all set; the ticket comes from the branch or
// last commit, the feature from its parent epic. Never throws, never returns the token.
// shortcut: "connected" means configured, not a verified login; call /rest/api/3/myself when a real check matters.
export async function jiraStatus(cwd = process.cwd()) {
  const { JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN } = process.env;
  if (!(JIRA_BASE_URL && JIRA_EMAIL && JIRA_API_TOKEN)) return { connected: false };
  const t = await resolveTags({ cwd });
  return { connected: true, ticket: t.ticket ?? null, feature: t.feature ?? null };
}
