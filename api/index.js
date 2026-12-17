// Vercel entry: every path runs the same request handler as `npm start`.
// shortcut: the ledger lives in /tmp, which Vercel wipes between cold starts, so keys, chats and costs do not persist; use a real host for that.
process.env.KIF_DB ||= '/tmp/ledger.db';
const { createApp } = await import('../src/server.js');
const handle = createApp().listeners('request')[0];
export default (req, res) => handle(req, res);
