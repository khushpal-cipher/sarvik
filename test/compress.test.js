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
