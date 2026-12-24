// Log hygiene: no prompt text, answer text, gateway key or customer name in the server log, the ledger or an error body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startGateway, fakeUpstream } from './spawn.js';

const PROMPT = 'KIF-SENTINEL-9f3a-prompt', ANSWER = 'KIF-SENTINEL-9f3a-answer', TEAM = 'KIF-SENTINEL-9f3a-customer';
const KEY = 'kif_' + crypto.randomBytes(24).toString('base64url');
const LEAKS = [PROMPT, ANSWER, TEAM, KEY, 'KIF-SENTINEL'];

test('the sentinel and the key appear nowhere in the log file, the ledger or the error bodies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-hygiene-')), log = join(dir, 'gateway.log'), dbPath = join(dir, 'ledger.db');
  const up = await fakeUpstream(() => `Here is the answer: ${ANSWER}`);
  const db = new DatabaseSync(dbPath);
  db.exec('create table if not exists keys (hash text primary key, team text not null, created integer not null)');
  db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), TEAM, Date.now());
  db.close();
  const gw = await startGateway({ env: { KIF_DB: dbPath, FAKE_UPSTREAM_URL: up.url }, log });
  const call = (body, headers = {}, key = KEY) => fetch(gw.url + '/v1/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ask = (content, extra = {}) => ({ model: 'kif/auto', messages: [{ role: 'user', content }], ...extra });
  try {
    const ok = await call(ask(`Summarise this: ${PROMPT}`), { 'x-kif-data-version': 'v1', 'x-kif-tags': 'ticket=DEV-1' });
    assert.equal(ok.status, 200);
    assert.match(JSON.stringify(await ok.json()), new RegExp(ANSWER), 'the answer itself reaches the client');
    // error paths: every one of these bodies must be free of the prompt, the key and the customer
    const errors = await Promise.all([
      call(ask(`ERROR_500_ALL ${PROMPT}`)),                                            // upstream 500
      call(`{"messages":[{"role":"user","content":"${PROMPT}"`),                       // malformed JSON
      call(ask(`${PROMPT} as JSON`, { response_format: { type: 'json_schema', json_schema: { schema: { type: 'object', required: ['x'] } } } }),
        { 'x-kif-gate': 'strict' }),                                                    // gate failure
      call(ask(PROMPT, { reasoning_effort: PROMPT })),                                  // bad parameter
      call(ask(PROMPT), {}, KEY + 'x'),                                                 // bad key
      fetch(gw.url + '/v1/messages', { method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ messages: [] }) }),
    ]);
    const bodies = await Promise.all(errors.map(r => r.text()));
    assert.deepEqual(errors.map(r => r.status), [502, 400, 422, 400, 401, 400]);
    for (const b of bodies) for (const s of LEAKS) assert.ok(!b.includes(s), `error body leaks ${s}: ${b}`);
  } finally { await gw.stop('SIGTERM'); up.close(); }

  const text = readFileSync(log, 'utf8');
  for (const s of LEAKS) assert.ok(!text.includes(s), `the log file contains ${s}`);

  const ro = new DatabaseSync(dbPath, { readOnly: true });
  const rows = ro.prepare('select * from requests').all();
  ro.close();
  assert.equal(rows.length, 3, 'the ledger recorded the answer, the 502 and the gate failure');
  const dump = rows.map(r => Object.values(r).join('\u0001')).join('\n');
  for (const s of LEAKS) assert.ok(!dump.includes(s), `the ledger contains ${s}`);
  assert.ok(rows.every(r => r.team === null || /^t_[0-9a-f]{12}$/.test(r.team)), 'the team is a hash, never the name');
  assert.ok(rows.some(r => JSON.parse(r.tags).ticket === 'DEV-1'), 'tags are kept');
  rmSync(dir, { recursive: true, force: true });
});
