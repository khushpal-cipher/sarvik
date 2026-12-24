// Provider order: a configured key, then a running local Ollama, then the keyless tier as the last resort.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { available, probeOllama } from '../src/upstream.js';
import { ladder } from '../src/taskpolicy.js';

const pulled = new Set(['gpt-oss:20b']);
// what the router does with available(): a stable sort by tier, then the first model of the lowest tier
const first = models => [...models].sort((a, b) => a.tier - b.tier)[0];
const lanes = (models, id) => models.find(m => m.id === id)?.providers.map(p => p.name);

test('all three available: the configured key first, Ollama second, keyless last', () => {
  const m = available({ GROQ_API_KEY: 'k' }, pulled);
  assert.equal(first(m).id, 'gpt-oss-20b');
  assert.deepEqual(lanes(m, 'gpt-oss-20b'), ['groq', 'ollama']);
  assert.equal(m.at(-1).id, 'openai-fast', 'the keyless model sorts after every keyed or local model');
  const tier0 = m.filter(x => x.tier === 0).map(x => x.id);
  assert.deepEqual(tier0, ['gpt-oss-20b', 'openai-fast'], 'within a tier the keyless model is the last resort');
});

test('only Ollama running: Ollama serves, keyless stays behind it', () => {
  const m = available({}, pulled);
  assert.equal(first(m).id, 'gpt-oss-20b');
  assert.deepEqual(lanes(m, 'gpt-oss-20b'), ['ollama']);
  assert.deepEqual(m.map(x => x.id), ['gpt-oss-20b', 'openai-fast']);
});

test('nothing but keyless: the keyless model is the only one live', () => {
  const m = available({}, null);
  assert.deepEqual(m.map(x => x.id), ['openai-fast']);
  assert.deepEqual(lanes(m, 'openai-fast'), ['pollinations']);
  assert.deepEqual(available({ KIF_KEYLESS: '0' }, null), [], 'and it can be switched off');
});

test('Ollama counts only when it is running and has the model pulled', async () => {
  assert.deepEqual(available({}, new Set(['llama3:8b'])).map(x => x.id), ['openai-fast'], 'running without the model: not offered');
  const srv = http.createServer((q, r) => r.end(JSON.stringify({ models: [{ name: 'gpt-oss:20b' }] }))).listen(0);
  await new Promise(r => srv.once('listening', r));
  const env = { OLLAMA_URL: `http://127.0.0.1:${srv.address().port}/v1` };
  assert.deepEqual([...await probeOllama(env)], ['gpt-oss:20b']);
  srv.close();
  assert.equal(await probeOllama({ OLLAMA_URL: 'http://127.0.0.1:9/v1' }), null, 'nothing listening: not running');
});

test('when every keyed or local rung fails, the keyless model is the last rung', () => {
  const byTier = [...available({ GROQ_API_KEY: 'k' }, pulled)].sort((a, b) => a.tier - b.tier);
  const rungs = ladder(byTier, byTier[0]).map(m => m.id);
  assert.equal(rungs[0], 'gpt-oss-20b');
  assert.equal(rungs.at(-1), 'openai-fast');
  assert.equal(rungs.filter(id => id === 'openai-fast').length, 1);
  const only = [...available({}, null)];
  assert.deepEqual(ladder(only, only[0]).map(m => m.id), ['openai-fast'], 'keyless alone: one rung, not repeated');
});

// ---- item 21: temperature ----
const { bodies, base, KEY, close } = await import('./helpers.js');
test.after(close);
test('temperature reaches the provider unchanged on all three doors; out of range is a 400 with no call', async () => {
  const messages = [{ role: 'user', content: 'Name a random animal.' }];
  const doors = { '/v1/chat/completions': { messages }, '/v1/messages': { messages, max_tokens: 20 }, '/v1/responses': { input: 'Name a random animal.' } };
  const send = (path, temperature) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', ...doors[path], temperature }) });
  for (const path of Object.keys(doors)) {
    for (const t of [0, 1.5]) {
      bodies.length = 0;
      assert.equal((await send(path, t)).status, 200, path);
      assert.equal(bodies[0].temperature, t, path);
    }
    bodies.length = 0;
    for (const t of [-0.1, 2.1, '1']) {
      const r = await send(path, t);
      assert.deepEqual([r.status, (await r.json()).error.param], [400, 'temperature'], `${path} ${t}`);
    }
    assert.equal(bodies.length, 0);
  }
});
