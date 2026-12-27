// The Markdown a document is made from, as a flat list of blocks that pdf.js and slides.js both draw, and the charts in it.
// Read line by line, so a long text costs its length and nothing more. shortcut: the Markdown people and models really
// write (headings, lists, tables, quotes, code, bold), no nested quotes, footnotes or images; use a parser when one is missed.
export const MAX_TEXT = 200_000;
export const bad = (message, status = 400, code = 'invalid_request') => Object.assign(new Error(message), { status, code });

// **bold** and `code` stay as styled runs; the other marks go, and a link keeps its address next to its text
export function inline(s) {
  const runs = [], add = (text, x = {}) => { if (text) runs.push({ text, ...x }); };
  const soft = t => t.replace(/!?\[([^\][]{1,500})\]\(([^()\s]{1,2000})\)/g, (_, a, b) => a === b ? a : `${a} (${b})`).replace(/(^|[\s(])[*_](?=[^\s*_])([^*_]{1,500})[*_](?=$|[\s.,;:!?)])/g, '$1$2').replace(/\\([\\`*_{}[\]()#+.!|-])/g, '$1');
  for (const p of String(s).split(/(`[^`]{1,2000}`|\*\*[^*]{1,2000}\*\*|__[^_]{1,2000}__)/)) {
    if (/^`[^`]+`$/.test(p)) add(p.slice(1, -1), { mono: true });
    else if (/^(\*\*[^*]+\*\*|__[^_]+__)$/.test(p)) add(soft(p.slice(2, -2)), { bold: true });
    else add(soft(p));
  }
  return runs;
}
export const plain = runs => runs.map(r => r.text).join('');

// ```chart {"type": "bar", "title": "...", "labels": [...], "series": [{"name": "...", "values": [...]}]}
export function chartOf(json) {
  let c;
  try { c = typeof json === 'string' ? JSON.parse(json) : json; } catch { throw bad('a chart block must hold JSON: {"type": "bar", "title": "...", "labels": ["..."], "series": [{"name": "...", "values": [1]}]}'); }
  const type = c?.type ?? 'bar', labels = c?.labels, series = c?.series ?? (c?.values && [{ values: c.values }]);
  if (!['bar', 'line', 'pie'].includes(type)) throw bad('a chart\'s "type" is bar, line or pie');
  if (!Array.isArray(labels) || !labels.length || labels.length > 60) throw bad('a chart needs 1 to 60 "labels"');
  if (!Array.isArray(series) || !series.length || series.length > 6) throw bad('a chart needs 1 to 6 "series", each {"name", "values"}');
  for (const s of series) if (!Array.isArray(s?.values) || s.values.length !== labels.length || !s.values.every(v => Number.isFinite(v) && Math.abs(v) < 1e15)) throw bad(`every series of a chart needs ${labels.length} numbers, one for each label`);
  if (type === 'pie' && (series.length > 1 || labels.length > 8 || series[0].values.some(v => v < 0) || !series[0].values.some(v => v > 0))) throw bad('a pie chart takes one series of 1 to 8 values, none below 0 and not all 0');
  return { type, title: String(c.title ?? '').slice(0, 200), labels: labels.map(l => String(l).slice(0, 60)), series: series.map((s, i) => ({ name: String(s.name ?? (series.length > 1 ? `Series ${i + 1}` : '')).slice(0, 60), values: s.values })) };
}

// strict: a chart that cannot be drawn is an error; otherwise its text stays in the document as it was written
export function parse(text, { strict = false } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw bad('there is no text to make a document from');
  if (text.length > MAX_TEXT) throw bad(`the text is ${text.length} characters, and a document takes ${MAX_TEXT} at most`, 413, 'payload_too_large');
  const lines = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\ufeff\ud800-\udfff]/gu, '').split('\n'), out = [];
  const cells = l => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).slice(0, 12).map(c => inline(c.trim()));
  let para = [];
  const flush = () => { if (para.length) out.push({ t: 'p', runs: inline(para.join(' ')) }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; let m;
    if ((m = /^\s{0,3}(```+|~~~+)\s*(\S*)/.exec(l))) {
      flush();
      const body = [], end = m[1];
      while (++i < lines.length && !lines[i].trimStart().startsWith(end)) body.push(lines[i]);
      if (m[2].toLowerCase() === 'chart') try { out.push({ t: 'chart', chart: chartOf(body.join('\n')) }); continue; } catch (e) { if (strict) throw e; }
      out.push({ t: 'code', lines: body });
    } else if (!l.trim()) flush();
    else if ((m = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(l))) { flush(); out.push({ t: 'h', level: m[1].length, runs: inline(m[2].replace(/\s#+$/, '')).map(r => ({ text: r.text })) }); }
    else if (/^\s{0,3}([-*_])\s*(\1\s*){2,}$/.test(l)) { flush(); out.push({ t: 'rule' }); }
    else if (l.includes('|') && /^[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('|')) {
      flush();
      const rows = [cells(l)]; i++;
      while (lines[i + 1]?.includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]));
      const n = rows[0].length;
      out.push({ t: 'table', rows: rows.map(r => Array.from({ length: n }, (_, c) => r[c] ?? [])) });
    } else if ((m = /^(\s*)([-*+•]|\d{1,4}[.)])\s+(.*)$/.exec(l))) {
      flush();
      let s = m[3];
      while (lines[i + 1]?.trim() && /^\s{2,}/.test(lines[i + 1]) && !/^\s*([-*+•]|\d{1,4}[.)])\s/.test(lines[i + 1]) && !/^\s*(```|~~~)/.test(lines[i + 1])) s += ' ' + lines[++i].trim();
      out.push({ t: 'li', depth: Math.min(3, m[1].length >> 1), mark: /\d/.test(m[2]) ? m[2] : '•', runs: inline(s) });
    } else if ((m = /^\s{0,3}>\s?(.*)$/.exec(l))) {
      flush();
      const q = [m[1]];
      while (/^\s{0,3}>/.test(lines[i + 1] ?? '')) q.push(lines[++i].replace(/^\s{0,3}>\s?/, ''));
      out.push({ t: 'quote', runs: inline(q.join(' ')) });
    } else para.push(l.trim());
  }
  flush();
  return out;
}
// The title given, or the first heading, or the default
export const titleOf = (blocks, title) => (String(title ?? '').replace(/\s+/g, ' ').trim() || plain(blocks.find(b => b.t === 'h')?.runs ?? []) || 'Document').slice(0, 200);

const COLORS = ['#42722a', '#2f6db5', '#c9791b', '#8a4fa3', '#5b6770', '#b23a48', '#1d8a8a', '#9a7b2f'];
export const fmt = v => Math.abs(v) >= 1e9 ? +(v / 1e9).toFixed(2) + 'B' : Math.abs(v) >= 1e6 ? +(v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e4 ? +(v / 1e3).toFixed(1) + 'k' : String(+v.toPrecision(4));
// Round steps from the lowest to the highest value, 0 always among them
function ticks(lo, hi) {
  lo = Math.min(0, lo); hi = Math.max(0, hi); if (lo === hi) hi = 1;
  const raw = (hi - lo) / 5, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find(k => k * p >= raw * 0.999) * p, out = [];
  for (let k = Math.floor(lo / step + 1e-9); ; k++) { out.push(+(k * step).toPrecision(12)); if (k * step >= hi - step * 1e-9) return out; }
}
// A chart as rectangles, lines, polygons and text in a w by h box, y downwards. width(text, size) measures.
export function draw(c, w, h, width) {
  const out = [], INK = '#141413', SOFT = '#5f5e5a', size = 8;
  const text = (s, x, y, o = {}) => out.push({ k: 'text', text: s, x, y, size, color: SOFT, align: 'left', ...o });
  const fit = (s, max) => { if (width(s, size) <= max) return s; while (s.length > 1 && width(s + '…', size) > max) s = s.slice(0, -1); return s + '…'; };
  let top = 0;
  if (c.title) { let s = 11; while (s > 6 && width(c.title, s) * 1.08 > w) s--; text(c.title, 0, 11, { size: s, color: INK, bold: true }); top = 22; }
  const legend = (items, x0, x1, y) => { // wraps; returns the height it took
    let x = x0; const y0 = y;
    for (const [i, s] of items.entries()) {
      const t = fit(s, x1 - x0 - 14), n = width(t, size) + 26;
      if (x > x0 && x + n > x1) { x = x0; y += 13; }
      out.push({ k: 'rect', x, y: y + 1, w: 8, h: 8, color: COLORS[i % COLORS.length] }); text(t, x + 12, y + 8); x += n;
    }
    return y - y0 + 16;
  };
  if (c.type === 'pie') {
    const v = c.series[0].values, sum = v.reduce((a, b) => a + b, 0), r = Math.min((h - top) / 2 - 4, w / 4), cx = r + 4, cy = top + r + 4;
    let a = -Math.PI / 2;
    v.forEach((x, i) => {
      const end = a + 2 * Math.PI * x / sum, n = Math.max(2, Math.ceil((end - a) / 0.05)), pts = [[cx, cy]];
      for (let k = 0; k <= n; k++) { const t = a + (end - a) * k / n; pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
      if (x > 0) out.push({ k: 'poly', pts, color: COLORS[i] });
      a = end;
      const y = cy - v.length * 8 + i * 16, x0 = cx + r + 24;
      out.push({ k: 'rect', x: x0, y, w: 8, h: 8, color: COLORS[i] });
      text(`${fit(c.labels[i], w - x0 - 90)}: ${fmt(x)} (${(100 * x / sum).toFixed(1)}%)`, x0 + 14, y + 7);
    });
    return out;
  }
  if (c.series.length > 1) top += legend(c.series.map(s => s.name), 0, w, top);
  const all = c.series.flatMap(s => s.values), ts = ticks(Math.min(...all), Math.max(...all)), lo = ts[0], hi = ts.at(-1);
  const left = Math.max(...ts.map(t => width(fmt(t), size))) + 8, bottom = h - (c.type === 'line' ? 26 : 16), y0 = top + 10, Y = v => bottom - (v - lo) / (hi - lo) * (bottom - y0);
  for (const t of ts) { out.push({ k: 'line', pts: [[left, Y(t)], [w, Y(t)]], color: t === 0 ? '#8c8b85' : '#e3e2dc', width: 0.6 }); text(fmt(t), left - 6, Y(t) + 3, { align: 'right' }); }
  const n = c.labels.length, slot = (w - left) / n, every = Math.max(1, Math.ceil(n * 26 / (w - left)));
  c.labels.forEach((l, i) => { if (i % every === 0) text(fit(l, slot * every - 3), left + slot * (i + 0.5), h - 4, { align: 'center' }); });
  const say = c.series.length === 1 && slot >= 24; // the numbers themselves, where there is room
  c.series.forEach((s, j) => {
    const color = COLORS[j];
    if (c.type === 'bar') {
      const bw = Math.min(slot * 0.72, 60 * c.series.length) / c.series.length, x0 = i => left + slot * (i + 0.5) + (j - c.series.length / 2) * bw;
      s.values.forEach((v, i) => { const y = Math.min(Y(v), Y(0)), hh = Math.abs(Y(v) - Y(0)); if (hh > 0) out.push({ k: 'rect', x: x0(i), y, w: Math.max(0.5, bw - (c.series.length > 1 ? 1 : 0)), h: hh, color }); });
    } else {
      const pts = s.values.map((v, i) => [left + slot * (i + 0.5), Y(v)]);
      if (n > 1) out.push({ k: 'line', pts, color, width: 1.8 });
      if (n <= 20) for (const [x, y] of pts) out.push({ k: 'rect', x: x - 2, y: y - 2, w: 4, h: 4, color });
    }
    if (say) s.values.forEach((v, i) => text(fmt(v), left + slot * (i + 0.5), (c.type === 'bar' ? v < 0 : v < (s.values[i - 1] ?? v) || (v < s.values[i + 1] && !i)) && !(v > s.values[i + 1]) ? Y(v) + 11 : Y(v) - 5, { align: 'center', color: INK }));
  });
  return out;
}
