// Python blocks of an answer, run in this browser in a worker of their own (src/python.js serves it). Each run starts
// fresh, sees nothing of the page and is ended after 30 seconds.
const LIMIT_MS = 30_000, MAX_OUT = 20_000;

// The text of an answer as [{ text } | { code, lang }]; a block that was never closed runs to the end
export function blocks(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(/^[ \t]*(`{3,}|~{3,})[ \t]*([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:^[ \t]*\1[`~]*[ \t]*(?:\n|$)|$(?![\s\S]))/gm)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ code: m[3].replace(/\n$/, ''), lang: m[2].toLowerCase() }); at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

// Runs code; onOut(all output so far). Returns { stop, done }: done resolves to '' or to why it ended early.
export function runPython(code, onOut, { make = () => new Worker('/python/worker.mjs', { type: 'module' }), limit = LIMIT_MS } = {}) {
  const w = make(); let out = '', timer, end;
  const done = new Promise(resolve => { end = why => { clearTimeout(timer); w.terminate(); resolve(why); }; });
  const show = t => { if (!t) return true; out += t.replace(/\n?$/, '\n'); if (out.length > MAX_OUT) { onOut(out.slice(0, MAX_OUT)); end(`It printed more than ${MAX_OUT.toLocaleString('en-US')} characters and was stopped.`); return false; } onOut(out); return true; };
  w.onmessage = ({ data: { kind, text } }) => {
    if (kind === 'ready') timer = setTimeout(() => end(`Stopped after ${limit / 1000} seconds.`), limit); // loading Python does not count
    else if (kind === 'out') show(text);
    else if (show(text)) end(kind === 'error' ? 'It ended with an error.' : '');
  };
  w.onerror = e => { e.preventDefault?.(); end('Python could not be started in this browser.'); };
  w.postMessage(code);
  return { stop: () => end('Stopped.'), done };
}
