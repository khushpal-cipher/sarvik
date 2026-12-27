// Dictation and voice chat with what the browser has built in. Nothing here goes through the gateway: the browser turns
// speech into text and text into speech, some with a service of the browser's maker (the page says so).
const plain = t => t.replace(/```[\s\S]*?(```|$)/g, ' (code, on the screen) ').replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^[#>\-*\s]+/gm, '').replace(/\*\*|__/g, '');
// Chrome stops a long text after about 15 seconds, so it is read a sentence at a time
export const sentences = t => plain(t).split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean).flatMap(s => s.match(/.{1,200}(?=\s|$)|.{1,200}/g));

// onText(text, final): what was heard so far. onState(listening): the microphone is on or off. onError(sentence).
export function voice({ Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition, synth = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance, lang = navigator.language, onText, onState = () => {}, onError = () => {} }) {
  let rec = null, stopped = false;
  const WHY = { 'not-allowed': 'the browser may not use the microphone. Allow it for this page in the browser settings', 'service-not-allowed': 'the browser does not allow speech recognition here', network: 'the speech service of the browser cannot be reached', 'audio-capture': 'no microphone was found', 'language-not-supported': `the browser cannot recognise ${lang}` };
  // The voices that work on this computer; one that sends the text away is not used
  const local = () => { const all = synth?.getVoices().filter(v => v.localService) ?? [], short = lang.split('-')[0]; return all.find(v => v.lang === lang && v.default) ?? all.find(v => v.lang === lang) ?? all.find(v => v.lang.split(/[-_]/)[0] === short); };
  return {
    canListen: !!Recognition, get canSpeak() { return !!local(); }, get listening() { return !!rec; },
    // Resolves to what was said, '' when nothing was heard, null when it failed or was stopped
    async listen() {
      if (rec || !Recognition) return null;
      const r = rec = new Recognition(); stopped = false;
      r.lang = lang; r.interimResults = true; r.continuous = false;
      try { if (await Recognition.available?.({ langs: [lang], processLocally: true }) === 'available') r.processLocally = true; } catch { /* an older browser: its own way */ }
      if (stopped) { rec = null; return null; }
      return new Promise(done => {
        let text = '', failed = false;
        r.onresult = e => { const all = [...e.results]; text = all.map(x => x[0].transcript).join(''); onText(text, all.every(x => x.isFinal)); };
        r.onerror = e => { if (e.error === 'no-speech') return; failed = true; if (e.error !== 'aborted') onError(WHY[e.error] ?? `speech recognition failed (${e.error})`); };
        r.onend = () => { rec = null; onState(false); done(failed || stopped ? null : text.trim()); };
        try { r.start(); onState(true); } catch (e) { rec = null; onError(e.message); done(null); }
      });
    },
    stop() { stopped = true; rec?.abort?.(); synth?.cancel(); },
    async speak(text) {
      const v = local(); if (!v) return; stopped = false;
      for (const s of sentences(text)) { if (stopped) return; await new Promise(done => { const u = new Utterance(s); u.voice = v; u.lang = v.lang; u.onend = u.onerror = done; synth.speak(u); }); }
    },
  };
}
