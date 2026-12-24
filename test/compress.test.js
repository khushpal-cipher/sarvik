process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
const { compressMessages, estTokens } = await import('../src/compress.js');

const filler = i => `Section ${i}. Our office plants are watered on Tuesdays and the coffee machine on floor ${i} was ` +
  `serviced last spring. The parking garage closes at nine and visitors sign in at the front desk with a badge.`;
const answer = 'Refund window: annual plans bought through KIF-12 checkout can be refunded within 30 days of purchase.';
const dup = 'Holiday calendar: the team takes the last week of December off and support runs a skeleton rota.';
const doc = [...Array.from({ length: 17 }, (_, i) => filler(i + 1)), answer, dup, dup].join('\n\n'); // 20 paragraphs; the assistant line is passage 21

const messages = [
  { role: 'system', content: 'You answer customer questions about billing.' },
  { role: 'user', content: doc },
  { role: 'assistant', content: 'Thanks, I have read the handbook.' },
  { role: 'user', content: 'What is the refund window for annual plans from KIF-12?' },
];

test('keeps system and last message, the answer passage; drops filler and duplicates', () => {
  const { messages: out, stats } = compressMessages({ messages, task: messages.at(-1).content });
  assert.equal(out[0].content, messages[0].content);
  assert.equal(out.at(-1).content, messages.at(-1).content);
  const kept = out[1].content;
  assert.ok(kept.includes(answer), 'answer passage survives byte-identical');
  assert.ok(!kept.includes('office plants'), 'filler dropped');
  assert.ok(kept.split(dup).length - 1 <= 1, 'duplicate appears at most once');
  assert.match(out.map(m => m.content).join('\n'), /\[kif: context compressed, \d+ of 21 passages dropped/);
  assert.ok(stats.saved_pct > 50, `saved ${stats.saved_pct}%`);
  assert.equal(stats.before_tokens, messages.reduce((n, m) => n + estTokens(m.content), 0));
});

test('duplicated relevant paragraph is kept once', () => {
  const msgs = [{ role: 'user', content: [filler(1), dup, dup, filler(2)].join('\n\n') }, { role: 'user', content: 'When is the holiday calendar break in December?' }];
  const out = compressMessages({ messages: msgs, task: msgs[1].content }).messages[0].content;
  assert.equal(out.split(dup).length - 1, 1);
});

test('short constraint messages and tool results are never touched', () => {
  const msgs = [{ role: 'user', content: 'Reply only in JSON.' }, { role: 'tool', tool_call_id: 'a', content: doc },
    { role: 'user', content: 'refund?' }];
  assert.deepEqual(compressMessages({ messages: msgs, task: 'refund?' }).messages, msgs);
});

// ---- item 106: old turns of a long chat as one summary ----
const { summarise } = await import('../src/compress.js');
const { fakeUpstream, startGateway } = await import('./spawn.js');
const u = content => ({ role: 'user', content }), a = content => ({ role: 'assistant', content });
const long = [u('Our account number is KD-4471 and Marta Lindqvist signs the orders. The budget is EUR 12,500.'), a(doc), ...Array.from({ length: 6 }, (_, i) => [u(`And part ${i}?\n\n  keep  this   spacing`), a(filler(i) + ' ' + filler(i + 20))]).flat(), u('Who signs the orders?')];
const good = 'The account number is KD-4471. Marta Lindqvist signs the orders. The budget is EUR 12,500.';

test('a summary replaces the old turns; the recent ones are byte-identical; an invented number, code or name refuses it', async () => {
  const sys = { role: 'system', content: 'Be brief.' }, run = (text, extra) => summarise({ messages: [sys, ...long], ask: async () => text, over: 500, ...extra });
  const r = await run(good), n = r.stats.messages_summarised;
  assert.deepEqual(r.messages.slice(3), long.slice(n));
  assert.equal(JSON.stringify(r.messages.slice(3)), JSON.stringify(long.slice(n)), 'byte-identical');
  assert.ok(long.length - n >= 6 && long[n].role === 'user' && r.messages[1].content.includes(good) && r.messages[0] === sys);
  assert.ok(r.stats.tokens_after_est < r.stats.tokens_before_est / 2);
  for (const bad of [good.replace('4471', '4417'), good.replace('12,500', '12,600'), good.replace('Lindqvist', 'Lindgren'), good + ' Refund is due in 45 days.', good + ' Peter Novak agreed.']) {
    const x = await run(bad);
    assert.match(x.why, /not in the chat/, bad); assert.deepEqual(x.messages, [sys, ...long], 'the chat goes as it was');
  }
  assert.match((await run(null, { ask: async () => { throw new Error('busy'); } })).why, /busy/);
  assert.equal((await run(good, { over: 1e6 })).why, 'short');
  let asked = 0;
  const next = [sys, ...long, a('Marta Lindqvist.'), u('Thanks. And the budget?')], again = await summarise({ messages: next, saved: r.summary, over: 800, ask: async () => { asked++; return good; } });
  assert.deepEqual([asked, again.stats.messages_summarised], [0, n], 'the stored summary is used again');
  const changed = [sys, u('Our account number is KD-9 and Marta Lindqvist signs the orders. The budget is EUR 12,500.'), ...long.slice(1)];
  assert.match((await summarise({ messages: changed, saved: r.summary, over: 500, ask: async () => good })).why, /not in the chat/, 'an edited turn makes the stored one useless');
});

test('through the gateway: only a chat that asks for it, stored with the chat, priced, and named in the reply', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs'), { join } = await import('node:path'), { DatabaseSync } = await import('node:sqlite');
  const seen = [], up = await fakeUpstream(b => { seen.push(b); return b.messages[0].content.startsWith('You shorten') ? good : 'Marta Lindqvist signs them.'; });
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'kif-sum-')), KIF_DB = join(dir, 'l.db');
  const gw = await startGateway({ env: { KIF_DB, KIF_ADMIN_KEY: 'adm', FAKE_UPSTREAM_URL: up.url, KIF_SUMMARY_OVER: '500' }, log: join(dir, 'log') });
  const post = (path, headers, body, method = 'POST') => fetch(gw.url + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const { key } = await (await post('/api/keys', { 'x-admin-key': 'adm' }, { team: 't' })).json(), auth = { authorization: 'Bearer ' + key }, body = { model: 'kif/gpt-oss-20b', messages: long };
    assert.equal((await (await post('/v1/chat/completions', auth, body)).json()).kif.summary, undefined, 'off for API calls');
    assert.deepEqual(seen.pop().messages, long);
    await post('/api/chats/chat-sum', auth, { messages: long.slice(0, -1) }, 'PUT');
    const r = await post('/v1/chat/completions', { ...auth, 'x-kif-summary': 'chat-sum' }, body), { kif } = await r.json();
    assert.equal(kif.summary.used, true); assert.equal(r.headers.get('x-kif-summary'), String(kif.summary.messages_summarised));
    assert.equal(seen.length, 2); assert.ok(seen[1].messages[0].content.includes(good)); assert.deepEqual(seen[1].messages.slice(2), long.slice(kif.summary.messages_summarised));
    const db = new DatabaseSync(KIF_DB); assert.equal(JSON.parse(db.prepare('select summary from chats').get().summary).text, good);
    assert.equal(JSON.parse(db.prepare('select attempts from requests order by id desc').get().attempts).length, 2, 'the summary is paid for like any call'); db.close();
  } finally { await gw.stop('SIGKILL'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});
