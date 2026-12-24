// Stop sequences, matched here and not by the provider: a provider says only "stop" and never which sequence matched.
// push(text) returns what may be sent on and holds back a tail that could still turn into a match; hit is the
// sequence that matched (the earliest in the text). end() returns the held tail when the text is over.
export function matcher(stops) {
  let held = '';
  const m = { hit: null,
    push(text) {
      const buf = held + text;
      let at = -1;
      for (const s of stops) { const i = buf.indexOf(s); if (i >= 0 && (at < 0 || i < at)) { at = i; m.hit = s; } }
      if (at >= 0) { held = ''; return buf.slice(0, at); }
      let keep = Math.min(buf.length, Math.max(...stops.map(s => s.length)) - 1);
      while (keep && !stops.some(s => s.startsWith(buf.slice(-keep)))) keep--;
      held = buf.slice(buf.length - keep);
      return buf.slice(0, buf.length - keep);
    },
    end() { const rest = held; held = ''; return rest; } };
  return m;
}
