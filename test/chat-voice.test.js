// Item 163: dictation and voice chat against a stand-in for the browser's own speech parts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { voice, sentences } from '../public/assets/chat-voice.js';

const browser = (script, { local = 'unavailable' } = {}) => { const made = []; return { made, Recognition: class {
  static available = async o => (assert.equal(o.processLocally, true), local);
  constructor() { made.push(this); }
  start() { setTimeout(() => { for (const s of script) s.error ? this.onerror(s) : this.onresult({ results: s.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }); this.onend(); }); }
  abort() { this.onerror?.({ error: 'aborted' }); this.onend?.(); } } }; };
const make = (b, o = {}) => { const log = []; return { log, v: voice({ ...b, synth: null, lang: 'en-IN', onText: (t, f) => log.push([t, f]), onState: s => log.push(s), onError: e => log.push(e), ...o }) }; };

test('what is said arrives as it is heard, and silence, a refusal and a stop are told apart', async () => {
  const a = make(browser([[['hel', false]], [['hello ', true], ['there', true]]])); assert.equal(await a.v.listen(), 'hello there'); assert.deepEqual(a.log, [true, ['hel', false], ['hello there', true], false]);
  assert.equal(await make(browser([{ error: 'no-speech' }])).v.listen(), '');
  const no = make(browser([{ error: 'not-allowed' }])); assert.equal(await no.v.listen(), null); assert.match(no.log[1], /may not use the microphone/);
  const s = make(browser([])); const p = s.v.listen(); s.v.stop(); assert.equal(await p, null); assert.deepEqual(s.log, [], 'stopped before the microphone was on');
  const mid = make(browser([[['half', false]]], { local: 'available' })), q = mid.v.listen(); await new Promise(r => setImmediate(r)); mid.v.stop(); assert.equal(await q, null); assert.equal(mid.v.listening, false);
  const none = make({ Recognition: null }); assert.deepEqual([none.v.canListen, await none.v.listen()], [false, null]);
});
test('it asks for recognition on the computer only when the browser has it ready', async () => {
  for (const [local, want] of [['available', true], ['downloadable', undefined]]) { const b = browser([], { local }); await make(b).v.listen(); assert.equal(b.made[0].processLocally, want, local); assert.equal(b.made[0].lang, 'en-IN'); }
});
test('an answer is read a sentence at a time without its markup, and only by a voice on this computer', async () => {
  assert.deepEqual(sentences('## Title\n- **One.** Two `x`! See [docs](http://a)\n```js\ncode.here()\n```'), ['Title', 'One.', 'Two x!', 'See docs', '(code, on the screen)']);
  assert.ok(sentences('word '.repeat(300)).every(s => s.length <= 200));
  const said = [], synth = voices => ({ getVoices: () => voices, cancel() {}, speak(u) { said.push(u.text); setTimeout(u.onend); } }), Utterance = class { constructor(t) { this.text = t; } };
  const away = make({}, { Utterance, synth: synth([{ lang: 'en-IN', localService: false }]) }); assert.equal(away.v.canSpeak, false); await away.v.speak('Hi.'); assert.deepEqual(said, []);
  const here = make({}, { Utterance, synth: synth([{ lang: 'en_US', localService: true }]) }); await here.v.speak('Hi. You.'); assert.deepEqual(said, ['Hi.', 'You.']);
});
