// A PDF written by hand: A4, text in the fonts every reader has (so nothing is embedded), headings, lists, tables, code,
// quotes and charts. Those fonts hold the Western European letters only: anything else becomes "?", and `missing` counts it.
import { deflateSync } from 'node:zlib';
import { parse, titleOf, draw } from './markup.js';
import { NAME } from '../brand.js';

// Advance widths of Helvetica and Helvetica-Bold, characters 32 to 126, in thousandths of the size (Adobe's font metrics)
const W = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ').map(Number);
const B = '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'.split(' ').map(Number);
export const HIGH = { '€': [128, 556], '‚': [130, 222], 'ƒ': [131, 556], '„': [132, 333], '…': [133, 1000], '†': [134, 556], '‡': [135, 556], 'ˆ': [136, 333], '‰': [137, 1000], 'Š': [138, 667], '‹': [139, 333], 'Œ': [140, 1000], 'Ž': [142, 611],
  '‘': [145, 222], '’': [146, 222], '“': [147, 333], '”': [148, 333], '•': [149, 350], '–': [150, 556], '—': [151, 1000], '˜': [152, 333], '™': [153, 1000], 'š': [154, 500], '›': [155, 333], 'œ': [156, 944], 'ž': [158, 500], 'Ÿ': [159, 667] };
const LATIN = { 'ß': 611, 'Æ': 1000, 'æ': 889, 'Ø': 778, 'ø': 611, '©': 737, '®': 737, '°': 400, '·': 278, '¡': 333, '«': 556, '»': 556, '×': 584, '÷': 584, '±': 584, '¬': 584, '¼': 834, '½': 834, '¾': 834, '¦': 260, '¨': 333, '´': 333, '¸': 333, '¯': 333, '¹': 333, '²': 333, '³': 333, 'ª': 370, 'º': 365, '¶': 537, '\u00a0': 278 };
// what these fonts lack but plain letters can say
const SAY = { '₹': 'Rs ', '→': '->', '←': '<-', '⇒': '=>', '↔': '<->', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', '−': '-', '‑': '-', '‐': '-', '✓': 'yes', '✔': 'yes', '✅': 'yes', '✗': 'no', '✘': 'no', '❌': 'no', '●': '•', '○': '•', '▪': '•', '′': "'", '″': '"', '\u2009': ' ', '\u202f': ' ', '\u2002': ' ', '\u2003': ' ', '\ufe0f': '', '\u200d': '' };
const known = ch => { const n = ch.codePointAt(0); return (n >= 32 && n <= 126) || (n >= 160 && n <= 255) || ch in HIGH; };
const wide = new Map();
const cw = (ch, font) => {
  if (font === 'F3') return 600;
  const k = font + ch; let v = wide.get(k);
  if (v == null) { const n = ch.charCodeAt(0), t = font === 'F2' ? B : W; v = n < 127 ? t[n - 32] : HIGH[ch]?.[1] ?? LATIN[ch] ?? t[ch.normalize('NFD').charCodeAt(0) - 32] ?? 556; wide.set(k, v); } // at most the 220 characters above, three fonts
  return v;
};
export const measure = (s, size, font = 'F1') => { let n = 0; for (const ch of s) n += cw(ch, font); return n * size / 1000; };
const hex = s => { let o = ''; for (const ch of s) o += (HIGH[ch]?.[0] ?? ch.charCodeAt(0)).toString(16).padStart(2, '0'); return `<${o}>`; };
const n2 = v => String(+v.toFixed(2));
const rgb = c => [1, 3, 5].map(i => n2(parseInt(c.slice(i, i + 2), 16) / 255)).join(' ');
const utf16 = s => { const b = Buffer.from('\ufeff' + s, 'utf16le').swap16(); return `<${b.toString('hex')}>`; };

const PW = 595, PH = 842, M = 56, INK = '#141413', SOFT = '#5f5e5a', LINE = '#d9d8d2', MAX_PAGES = 400;

export function makePdf(text, { title, strict = false } = {}) {
  const blocks = parse(text, { strict }), name = titleOf(blocks, title), pages = [], lost = new Set();
  let ops, y, missing = 0;
  const clean = s => { let o = ''; for (const ch of s) { if (known(ch)) o += ch; else if (ch in SAY) o += SAY[ch]; else { missing++; lost.add(ch); o += '?'; } } return o; };
  const page = () => { if (pages.length >= MAX_PAGES) throw Object.assign(new Error(`this text fills more than ${MAX_PAGES} pages`), { status: 413, code: 'payload_too_large' }); ops = []; pages.push(ops); y = M; };
  const need = h => { if (y + h > PH - M) page(); };
  const put = (s, x, base, size, font = 'F1', color = INK) => s && ops.push(`BT /${font} ${n2(size)} Tf ${rgb(color)} rg ${n2(x)} ${n2(PH - base)} Td ${hex(s)} Tj ET`);
  const rect = (x, top, w, h, color) => ops.push(`${rgb(color)} rg ${n2(x)} ${n2(PH - top - h)} ${n2(w)} ${n2(h)} re f`);
  const path = (pts, end) => ops.push(pts.map(([a, b], i) => `${n2(a)} ${n2(PH - b)} ${i ? 'l' : 'm'}`).join(' ') + ' ' + end);
  // styled runs -> lines of pieces that fit the width; a word longer than a line is cut
  const wrap = (runs, w, size, bold) => {
    const lines = [[]]; let left = w;
    for (const r of runs) {
      const font = r.mono ? 'F3' : bold || r.bold ? 'F2' : 'F1', sz = r.mono ? size * 0.92 : size;
      for (let word of clean(r.text).split(/( +)/)) {
        while (word) {
          let k = 0, ww = 0; // how much of the word fits one line, read no further than that
          for (const ch of word) { const c = cw(ch, font) * sz / 1000; if (k && ww + c > w) break; ww += c; k++; }
          if (ww > left && lines.at(-1).length) { lines.push([]); left = w; word = word.trimStart(); continue; }
          const rest = word.slice(k); word = word.slice(0, k);
          const last = lines.at(-1).at(-1);
          if (last?.font === font) last.text += word; else lines.at(-1).push({ text: word, font, size: sz });
          left -= ww; word = rest;
        }
      }
    }
    return lines;
  };
  const line = (pieces, x, base, color) => { for (const p of pieces) { put(p.text, x, base, p.size, p.font, color); x += measure(p.text, p.size, p.font); } };
  const lines = (ls, x, size, lead, color) => { for (const l of ls) { need(lead); line(l, x, y + size, color); y += lead; } };
  const full = PW - 2 * M;

  page();
  if (blocks[0].t !== 'h' || title) { lines(wrap([{ text: name }], full, 20, true), M, 20, 26); y += 10; }
  if (title && blocks[0].t === 'h' && blocks[0].runs.map(r => r.text).join('') === name) blocks.shift(); // not the same title twice
  for (const [i, b] of blocks.entries()) {
    if (b.t === 'h') {
      const size = [20, 15, 12.5, 11, 10.5, 10.5][b.level - 1], ls = wrap(b.runs, full, size, true);
      if (y > M) y += size * 0.7;
      need(ls.length * size * 1.3 + 40); // a heading is not left alone at the foot of a page
      lines(ls, M, size, size * 1.3); y += size * 0.35;
    } else if (b.t === 'p') { lines(wrap(b.runs, full, 10.5), M, 10.5, 15); y += 7; }
    else if (b.t === 'li') {
      const x = M + 14 * b.depth, ind = Math.max(14, measure(b.mark, 10.5) + 6), ls = wrap(b.runs, full - 14 * b.depth - ind, 10.5);
      need(15); put(clean(b.mark), x, y + 10.5, 10.5, 'F1', SOFT);
      lines(ls, x + ind, 10.5, 15); y += blocks[i + 1]?.t === 'li' ? 2 : 7;
    } else if (b.t === 'quote') {
      for (const l of wrap(b.runs, full - 16, 10.5)) { need(15); rect(M, y, 2, 15, LINE); line(l, M + 14, y + 10.5, SOFT); y += 15; }
      y += 7;
    } else if (b.t === 'code') {
      for (const s of b.lines.length ? b.lines : ['']) for (const l of wrap([{ text: s || ' ', mono: true }], full - 16, 9.5)) { need(12); rect(M, y, full, 12.2, '#f5f4ef'); line(l, M + 8, y + 9); y += 12; }
      y += 8;
    } else if (b.t === 'rule') { need(16); rect(M, y + 7, full, 0.6, LINE); y += 16; }
    else if (b.t === 'chart') {
      const h = b.chart.type === 'pie' ? 190 : 230;
      need(h); const top = y;
      for (const s of draw(b.chart, full, h, (t, z) => measure(clean2(t), z))) {
        if (s.k === 'rect') rect(M + s.x, top + s.y, s.w, s.h, s.color);
        else if (s.k === 'poly') { ops.push(`${rgb(s.color)} rg`); path(s.pts.map(([a, c]) => [M + a, top + c]), 'h f'); }
        else if (s.k === 'line') { ops.push(`${rgb(s.color)} RG ${n2(s.width)} w 1 j`); path(s.pts.map(([a, c]) => [M + a, top + c]), 'S'); }
        else { const t = clean(s.text), font = s.bold ? 'F2' : 'F1', n = measure(t, s.size, font); put(t, M + s.x - (s.align === 'right' ? n : s.align === 'center' ? n / 2 : 0), top + s.y, s.size, font, s.color); }
      }
      y += h + 12;
    } else if (b.t === 'table') {
      const cols = b.rows[0].length, pad = 5, size = 9.5, lead = 12.5;
      // each column asks for its longest cell, up to a limit; all of them then share the page width
      const ask = Array.from({ length: cols }, (_, c) => Math.min(220, Math.max(24, ...b.rows.map(r => measure(clean2(r[c].map(x => x.text).join('')), size, 'F2')))) + 2 * pad), sum = ask.reduce((a, x) => a + x, 0), w = ask.map(x => x * Math.min(full / sum, sum < full ? 1.6 : 1));
      const total = w.reduce((a, x) => a + x, 0), head = [];
      const row = (r, top) => {
        const cell = r.map((runs, c) => wrap(runs, w[c] - 2 * pad, size, top)), n = Math.max(...cell.map(x => x.length));
        if (n * lead + 2 * pad <= PH - 2 * M) need(n * lead + 2 * pad); // a row stays whole unless it is longer than a page
        for (let k = 0; k < n;) {
          need(lead + 2 * pad);
          const fit = Math.min(n - k, Math.floor((PH - M - y - 2 * pad) / lead));
          if (top) rect(M, y, total, fit * lead + 2 * pad, '#f0efe9');
          let x = M; cell.forEach((ls, c) => { ls.slice(k, k + fit).forEach((l, j) => line(l, x + pad, y + pad + size + j * lead - 0.5)); x += w[c]; });
          y += fit * lead + 2 * pad; k += fit; rect(M, y, total, 0.5, LINE);
        }
      };
      b.rows.forEach((r, k) => { if (k) { const at = pages.length; if (y + lead + 2 * pad > PH - M) page(); if (pages.length > at) row(b.rows[0], true); } row(r, k === 0); }); // the head again on a new page
      y += 12;
    }
  }
  function clean2(s) { let o = ''; for (const ch of s) o += known(ch) ? ch : SAY[ch] ?? '?'; return o; } // for measuring: counts nothing

  const objs = [], add = s => objs.push(s);
  add('<< /Type /Catalog /Pages 2 0 R /Lang (en) /ViewerPreferences << /DisplayDocTitle true >> >>');
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${7 + 2 * i} 0 R`).join(' ')}] >>`);
  for (const f of ['Helvetica', 'Helvetica-Bold', 'Courier']) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`);
  add(`<< /Title ${utf16(name)} /Producer ${utf16(NAME)} /CreationDate (D:${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}Z) >>`);
  pages.forEach((p, i) => {
    ops = p; const s = `${i + 1} / ${pages.length}`; put(s, PW - M - measure(s, 8), PH - 30, 8, 'F1', SOFT);
    const body = deflateSync(p.join('\n'));
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Contents ${8 + 2 * i} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> >>`);
    add([`<< /Length ${body.length} /Filter /FlateDecode >>\nstream\n`, body, '\nendstream']);
  });
  const parts = [Buffer.from('%PDF-1.4\n%âãÏÓ\n', 'latin1')], at = []; let off = parts[0].length;
  const out = b => { const x = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'); parts.push(x); off += x.length; };
  objs.forEach((o, i) => { at.push(off); out(`${i + 1} 0 obj\n`); for (const x of [].concat(o)) out(x); out('\nendobj\n'); });
  const xref = off;
  out(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return { body: Buffer.concat(parts), title: name, pages: pages.length, ...(missing && { missing: `${missing} character(s) the PDF fonts do not have were replaced by "?": ${[...lost].slice(0, 10).join(' ')}` }) };
}
