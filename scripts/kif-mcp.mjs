#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// MCP server over stdio: one JSON-RPC 2.0 object per line in, one per line out. Logs go to stderr only.
import { createInterface } from 'node:readline';
import { handle } from '../src/mcp.js';

const out = m => m && process.stdout.write(JSON.stringify(m) + '\n');
const pending = new Set();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
  const p = handle(msg).then(out, e => { console.error(e); out({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: 'internal error' } }); });
  pending.add(p); p.finally(() => pending.delete(p));
});
rl.on('close', async () => { await Promise.all(pending); process.exit(0); }); // answer everything already read, then exit
