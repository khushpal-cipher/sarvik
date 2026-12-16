// Fresh install, proved two ways: copy the project into an empty temp directory (no .env, no database, no keys),
// run `npm start` there, create a gateway key with scripts/keys.js, send one kif/auto question, and check:
// HTTP 200, a non-empty answer, exactly one ledger row.
//   offline: against a local stub that answers like Ollama. No network. Must pass every time; failing it exits 1.
//   live:    through the keyless third-party tier. Depends on an external service: its result is recorded, never fatal.
// Usage: npm run test:fresh  (both), or node scripts/test-fresh.mjs offline|live
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from '../src/brand.js';

const root = new URL('..', import.meta.url).pathname;
const SKIP = new Set(['.env', 'node_modules', '.git', 'bench', 'BENCH.md']);
const copyable = src => !SKIP.has(basename(src)) && !/\.(db|db-journal|db-wal|db-shm|pdf)$/.test(src);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A stub that looks like a local Ollama: /api/tags lists the model, /v1/chat/completions answers.
async function ollamaStub() {
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c);
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'gpt-oss:20b' }] }));
      const b = JSON.parse(raw || '{}');
      res.end(JSON.stringify({ id: 'stub', object: 'chat.completion', created: 1, model: b.model,
        choices: [{ index: 0, message: { role: 'assistant', content: b.max_tokens === 3 ? 'EASY'
          : 'Paris is the capital of France.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 8 } }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}

export async function fresh(mode) {
  const dir = mkdtempSync(join(tmpdir(), `kif-fresh-${mode}-`)), app = join(dir, 'app'), log = join(dir, 'server.log');
  cpSync(root, app, { recursive: true, filter: copyable });
  const leftovers = ['.env', DB_FILE].filter(f => existsSync(join(app, f)));
  if (leftovers.length) throw new Error('the copy is not fresh: ' + leftovers.join(', '));
  const stub = mode === 'offline' ? await ollamaStub() : null;
  // only what a new machine has: PATH and HOME. No provider key, no admin key, no test hooks.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, PORT: '0',
    ...(stub && { OLLAMA_URL: stub.url + '/v1', KIF_KEYLESS: '0' }) }; // live: a running local Ollama would still come first, as it should
  const out = { mode, status: null, answer: null, ledger_rows: null, served_by: null, error: null };
  let server;
  try {
    const key = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/keys.js', 'create', 'fresh-team'],
      { cwd: app, env, encoding: 'utf8' }).trim();
    writeFileSync(log, '');
    server = spawn('npm', ['start'], { cwd: app, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', d => writeFileSync(log, d, { flag: 'a' }));
    server.stderr.on('data', d => writeFileSync(log, d, { flag: 'a' }));
    let url;
    for (let i = 0; i < 200 && !url; i++) {
      url = /listening on (http:\/\/[\d.]+:\d+)/.exec(readFileSync(log, 'utf8'))?.[1];
      if (!url) { if (server.exitCode != null) throw new Error('npm start exited:\n' + readFileSync(log, 'utf8')); await sleep(50); }
    }
    if (!url) throw new Error('npm start did not listen within 10 s');
    const r = await fetch(url + '/v1/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'kif/auto', messages: [{ role: 'user', content: 'What is the capital of France?' }] }),
      signal: AbortSignal.timeout(120_000) });
    const body = await r.json();
    out.status = r.status;
    out.answer = body.choices?.[0]?.message?.content ?? null;
    out.served_by = body.kif?.served_by ?? null;
    out.error = body.error ? `${body.error.code}: ${body.error.message}` : null;
  } catch (e) { out.error = out.error ?? String(e.message ?? e); }
  finally {
    if (server?.pid) { try { process.kill(-server.pid, 'SIGTERM'); } catch {} await sleep(200); }
    stub?.close();
  }
  const dbFile = join(app, DB_FILE);
  if (existsSync(dbFile)) { const db = new DatabaseSync(dbFile, { readOnly: true }); out.ledger_rows = db.prepare('select count(*) n from requests').get().n; db.close(); }
  out.pass = out.status === 200 && !!out.answer?.trim() && out.ledger_rows === 1;
  rmSync(dir, { recursive: true, force: true });
  return out;
}

if (import.meta.main) {
  const modes = process.argv[2] ? [process.argv[2]] : ['offline', 'live'];
  let fatal = false;
  for (const m of modes) {
    const r = await fresh(m);
    const tag = m === 'live' ? ' (external service; recorded, never fails the run)' : '';
    console.log(`fresh install ${m}: ${r.pass ? 'PASS' : 'FAIL'}${tag}`);
    console.log('  ' + JSON.stringify({ status: r.status, answer: r.answer?.slice(0, 80), ledger_rows: r.ledger_rows, served_by: r.served_by, error: r.error?.slice(0, 200) }));
    if (m === 'offline' && !r.pass) fatal = true;
  }
  process.exit(fatal ? 1 : 0);
}
