// Item 166: code blocks of an answer and the worker that runs Python, with a stand-in for the Python files and the worker.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.KIF_PYTHON_DIR = mkdtempSync(join(tmpdir(), 'py-test-'));
import test from 'node:test';
import assert from 'node:assert/strict';
import { blocks, runPython } from '../public/assets/chat-python.js';
const { base, close } = await import('./helpers.js');
const { PYTHON_DIR, PYTHON_FILES } = await import('../src/python.js');
test.after(() => { close(); rmSync(PYTHON_DIR, { recursive: true }); });

test('an answer is cut into text and code, and nothing is lost', () => {
  assert.deepEqual(blocks('Look:\n```python\nprint(1)\n\nprint(2)\n```\nDone `x`.'), [{ text: 'Look:\n' }, { code: 'print(1)\n\nprint(2)', lang: 'python' }, { text: 'Done `x`.' }]);
  assert.deepEqual(blocks('```\nplain\n```'), [{ code: 'plain', lang: '' }]);
  assert.deepEqual(blocks('a\n```js\nnot closed\nstill code'), [{ text: 'a\n' }, { code: 'not closed\nstill code', lang: 'js' }]);
  assert.deepEqual(blocks('````md\n```\ninner\n```\n````\nend'), [{ code: '```\ninner\n```', lang: 'md' }, { text: 'end' }]);
  assert.deepEqual(blocks('no code'), [{ text: 'no code' }]); assert.deepEqual(blocks(''), []);
  const t0 = Date.now(); blocks('```\n'.repeat(5000)); blocks('`'.repeat(20000)); assert.ok(Date.now() - t0 < 2000, 'no slow pattern');
});

const worker = script => { const w = { ended: 0, terminate() { this.ended++; }, postMessage(code) { this.code = code; setTimeout(() => { for (const [kind, text] of script) if (!this.ended) this.onmessage({ data: { kind, text } }); }); } }; return w; };
test('output is shown as it comes, and an error, too much of it, a stop and a program that never ends all end the worker', async () => {
  const run = async (script, o) => { const w = worker(script), seen = []; const r = runPython('code', t => seen.push(t), { make: () => w, ...o }); return { why: await r.done, last: seen.at(-1), w }; };
  const ok = await run([['ready', ''], ['out', 'a'], ['out', 'b\n'], ['done', '3']]); assert.deepEqual([ok.why, ok.last, ok.w.ended, ok.w.code], ['', 'a\nb\n3\n', 1, 'code']);
  const bad = await run([['ready', ''], ['error', 'NameError: x']]); assert.match(bad.why, /error/); assert.match(bad.last, /NameError/);
  const much = await run([['ready', ''], ['out', 'x'.repeat(30000)], ['out', 'more']]); assert.match(much.why, /20,000/); assert.equal(much.last.length, 20000); assert.equal(much.w.ended, 1);
  const long = await run([['ready', '']], { limit: 20 }); assert.match(long.why, /Stopped after/); assert.equal(long.w.ended, 1);
  const w = worker([]), r = runPython('', () => {}, { make: () => w }); r.stop(); assert.equal(await r.done, 'Stopped.');
});

test('the files are served only when all are there, only those, and the worker may reach nothing else', async () => {
  const get = (p, h) => fetch(base + '/python/' + p, { headers: h });
  assert.equal((await get('worker.mjs')).status, 404); assert.equal((await fetch(base + '/api/config').then(r => r.json())).python, false);
  for (const f of PYTHON_FILES) writeFileSync(join(PYTHON_DIR, f), 'x'); writeFileSync(join(PYTHON_DIR, 'other.txt'), 'x');
  assert.equal((await fetch(base + '/api/config').then(r => r.json())).python, true);
  const w = await get('worker.mjs'); assert.equal(w.status, 200); assert.match(w.headers.get('content-type'), /^text\/javascript/);
  assert.equal(w.headers.get('content-security-policy'), `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src http://${new URL(base).host}/python/ https://${new URL(base).host}/python/`);
  assert.equal((await get('pyodide.asm.wasm')).headers.get('content-type'), 'application/wasm');
  for (const p of ['other.txt', '..%2Fpackage.json', '', '%2e%2e/package.json']) assert.equal((await get(p)).status, 404, p);
});
