// The product name lives here and nowhere else. Everything that shows it reads these constants:
// the server (HTML pages, model owner, startup line), the response metadata, the MCP server, the terminal view,
// tagging's user agent, the bench report, and README.md (rendered from README.template.md by `npm run readme`).
export const NAME = 'Kifayat';
export const TAGLINE = 'AI cost gateway';
export const SLUG = NAME.toLowerCase();
// The default ledger file keeps this fixed name when NAME changes, so a rename never starts an empty ledger.
export const DB_FILE = './kifayat.db';
