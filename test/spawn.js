// Starts the real gateway as a child process (PORT=0, a real file DB), with stdout and stderr captured to a file.
import { spawn } from 'node:child_process';
import { openSync, readFileSync, existsSync, statSync } from 'node:fs';
import http from 'node:http';

const root = new URL('..', import.meta.url).pathname;

export async function startGateway({ env, log, cwd = root }) {
  const from = existsSync(log) ? statSync(log).size : 0; // a reused log: read only what this process writes
  const fd = openSync(log, 'a');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'],
    { cwd, env: { PATH: process.env.PATH, PORT: '0', KIF_EMBED_URL: 'off', KIF_JUDGE_RATE: '0', KIF_BACKOFF_MS: '1', ...env },
      stdio: ['ignore', fd, fd] });
  for (let i = 0; i < 100; i++) {
    const port = /listening on http:\/\/[\d.]+:(\d+)/.exec(readFileSync(log, 'utf8').slice(from))?.[1];
    if (port) return { child, url: `http://127.0.0.1:${port}`, stop: sig => new Promise(r => { child.once('exit', r); child.kill(sig); }) };
    if (child.exitCode != null) break;
    await new Promise(r => setTimeout(r, 50));
  }
  child.kill('SIGKILL');
  throw new Error('gateway did not start:\n' + readFileSync(log, 'utf8'));
}

// A fake OpenAI-compatible upstream. reply(body) returns the answer text; SLEEP_<ms> in the prompt delays it; calls are counted.
// greedy: every answer uses all of max_tokens, the dearest it can be.
export async function fakeUpstream(reply = () => 'fine answer', { greedy = false } = {}) {
  const state = { calls: 0 };
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c);
    req.on('end', async () => {
      state.calls++;
      const b = JSON.parse(raw), ms = /SLEEP_(\d+)/.exec(raw)?.[1];
      if (ms) await new Promise(r => setTimeout(r, +ms));
      if (res.destroyed) return;
      if (raw.includes('ERROR_500_ALL')) { res.writeHead(500); return res.end('{"error":{"message":"upstream exploded"}}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
        choices: [{ index: 0, message: { role: 'assistant', content: b.max_tokens === 3 ? 'EASY' : reply(b) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: greedy ? b.max_tokens : 50 } }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return Object.assign(state, { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() });
}
