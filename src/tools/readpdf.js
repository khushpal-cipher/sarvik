// The text of a PDF, read here without a library: the text layer page by page, and the picture of a page that has none
// (a scan). Every PDF is somebody else's file, so sizes, depth and work are bounded and anything odd ends in a plain 400.
// shortcut: no passwords, no LZW, and letters come out in the order the file draws them; use a real parser when a kind of
// file people send does not read well.
import { inflateSync, deflateSync, crc32 } from 'node:zlib';
import { HIGH, measure } from './pdf.js';

export const MAX_PDF_BYTES = 5 * 1024 * 1024, MAX_READ_PAGES = 200;
const MAX_OUT = 60 * 1024 * 1024, MAX_WORK = 4_000_000, MAX_DEPTH = 40;
const bad = m => Object.assign(new Error(m), { status: 400, code: 'unsupported_file' });

class Name { constructor(n) { this.n = n; } }
class Ref { constructor(n) { this.n = n; } }
class Op { constructor(o) { this.o = o; } }
class Str { constructor(s) { this.s = s; } }
const END = Symbol('end'), WS = /[\0\t\n\f\r ]/, DELIM = /[()<>[\]{}/%\0\t\n\f\r ]/;

// Reads one value after another out of latin1 text. refs: "12 0 R" is a reference (in objects, not in page content)
class Lexer {
  constructor(s, at = 0, refs = true) { this.s = s; this.at = at; this.refs = refs; }
  skip() { const s = this.s; for (;;) { while (this.at < s.length && WS.test(s[this.at])) this.at++; if (s[this.at] !== '%') return; while (this.at < s.length && s[this.at] !== '\n' && s[this.at] !== '\r') this.at++; } }
  next(depth = 0) {
    if (depth > MAX_DEPTH) throw bad('this PDF is nested too deeply to read');
    this.skip();
    const s = this.s, c = s[this.at];
    if (c === undefined) return END;
    if (c === '/') { let e = this.at + 1; while (e < s.length && !DELIM.test(s[e])) e++; const n = s.slice(this.at + 1, e).replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))); this.at = e; return new Name(n); }
    if (c === '(') return this.literal();
    if (c === '<' && s[this.at + 1] === '<') {
      this.at += 2; const d = new Map();
      for (;;) { const k = this.next(depth + 1); if (k === END || (k instanceof Op && k.o === '>>')) return d; if (!(k instanceof Name)) continue; const v = this.next(depth + 1); if (v === END || (v instanceof Op && v.o === '>>')) return d; d.set(k.n, v); }
    }
    if (c === '<') { let e = s.indexOf('>', this.at); if (e < 0) e = s.length; const h = s.slice(this.at + 1, e).replace(/[^0-9a-f]/gi, ''); this.at = e + 1; return new Str(Buffer.from(h.length % 2 ? h + '0' : h, 'hex').toString('latin1')); }
    if (c === '[') { this.at++; const a = []; for (;;) { const v = this.next(depth + 1); if (v === END || (v instanceof Op && v.o === ']')) return a; a.push(v); } }
    if (c === '>' && s[this.at + 1] === '>') { this.at += 2; return new Op('>>'); }
    if (')>]{}'.includes(c)) { this.at++; return new Op(c); }
    let e = this.at; while (e < s.length && !DELIM.test(s[e])) e++;
    const w = s.slice(this.at, e); this.at = e;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) {
      if (this.refs && /^\d+$/.test(w)) { const r = /[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R(?![^()<>[\]{}/%\0\t\n\f\r ])/y; r.lastIndex = e; const m = r.exec(s); if (m) { this.at = r.lastIndex; return new Ref(Number(w)); } }
      return Number(w);
    }
    return w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : new Op(w);
  }
  literal() {
    const s = this.s, out = []; let depth = 1, i = this.at + 1;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') {
        const n = s[++i], o = /^[0-7]{1,3}/.exec(s.slice(i, i + 3));
        if (o) { out.push(String.fromCharCode(parseInt(o[0], 8) & 255)); i += o[0].length - 1; }
        else if (n === '\r') { if (s[i + 1] === '\n') i++; } else if (n !== '\n') out.push({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[n] ?? n ?? '');
      } else if (c === '(') { depth++; out.push(c); } else if (c === ')') { if (!--depth) break; out.push(c); } else out.push(c);
    }
    this.at = i + 1;
    return new Str(out.join(''));
  }
}

const a85 = s => { // ASCII85
  const out = []; let t = [], e = s.indexOf('~>'); s = (e < 0 ? s : s.slice(0, e)).replace(/\s/g, '').replace(/^<~/, '');
  for (const c of s) {
    if (c === 'z' && !t.length) { out.push(0, 0, 0, 0); continue; }
    t.push(c.charCodeAt(0) - 33);
    if (t.length === 5) { const n = t.reduce((a, x) => a * 85 + x, 0) >>> 0; out.push(n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255); t = []; }
  }
  if (t.length > 1) { const k = t.length - 1; while (t.length < 5) t.push(84); const n = t.reduce((a, x) => a * 85 + x, 0) >>> 0; out.push(...[n >>> 24, n >>> 16 & 255, n >>> 8 & 255].slice(0, k)); }
  return Buffer.from(out);
};
function unpredict(b, p, colors, bits, columns) {
  if (!(p >= 10)) return b;
  const bpp = Math.max(1, colors * bits >> 3), row = Math.ceil(colors * bits * columns / 8), n = Math.floor(b.length / (row + 1)), out = Buffer.alloc(n * row);
  for (let y = 0; y < n; y++) {
    const f = b[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const v = b[y * (row + 1) + 1 + x], l = x >= bpp ? out[y * row + x - bpp] : 0, u = y ? out[(y - 1) * row + x] : 0, ul = y && x >= bpp ? out[(y - 1) * row + x - bpp] : 0;
      const q = l + u - ul, a = Math.abs(q - l), c = Math.abs(q - u), d = Math.abs(q - ul);
      out[y * row + x] = v + (f === 1 ? l : f === 2 ? u : f === 3 ? l + u >> 1 : f === 4 ? (a <= c && a <= d ? l : c <= d ? u : ul) : 0);
    }
  }
  return out;
}

class File {
  constructor(bytes) {
    this.bytes = bytes; this.s = bytes.toString('latin1'); this.objs = new Map(); this.out = 0; this.work = 0; this.root = null; this.locked = false;
    const s = this.s, re = /(\d{1,9})[\0\t\n\f\r ]+\d{1,5}[\0\t\n\f\r ]+obj(?![a-z])|\btrailer\b/g;
    for (let m; (m = re.exec(s));) { // every object in the file, in file order: a later version of one replaces the earlier
      const lx = new Lexer(s, re.lastIndex), v = lx.next();
      if (m[1] === undefined) { this.trailer(v); re.lastIndex = Math.max(re.lastIndex, lx.at); continue; }
      const o = { v }; let at = lx.at;
      lx.skip();
      if (v instanceof Map && s.startsWith('stream', lx.at)) {
        let a = lx.at + 6; if (s[a] === '\r') a++; if (s[a] === '\n') a++;
        const len = v.get('Length'); let e = typeof len === 'number' && /^\s*endstream/.test(s.slice(a + len, a + len + 20)) ? a + len : s.indexOf('endstream', a);
        if (e < 0) e = s.length;
        Object.assign(o, { from: a, to: e }); at = e;
      }
      this.objs.set(Number(m[1]), o); re.lastIndex = Math.max(re.lastIndex, at);
      const type = v instanceof Map && v.get('Type')?.n;
      if (type === 'XRef') this.trailer(v);
      if (type === 'Catalog') this.catalog = Number(m[1]);
      if (type === 'ObjStm') { // objects packed into a stream
        const t = this.data(o).toString('latin1'), head = new Lexer(t), first = this.get(v.get('First')), n = Math.min(this.get(v.get('N')) || 0, 100_000);
        for (let i = 0; i < n; i++) {
          const num = head.next(), off = head.next();
          if (typeof num !== 'number' || typeof off !== 'number') break;
          const x = new Lexer(t, first + off).next(); this.objs.set(num, { v: x }); if (x instanceof Map && x.get('Type')?.n === 'Catalog') this.catalog = num;
        }
      }
    }
    if (this.locked) throw bad('this PDF is protected with a password or restrictions: save a copy without them');
  }
  // every repeated step and every byte is counted, so a small file cannot ask for endless work
  tick(n = 1) { if ((this.work += n) > MAX_WORK) throw bad('this PDF has more on its pages than can be read here'); }
  size(b) { if ((this.out += b.length) > MAX_OUT) throw bad('this PDF unpacks to more than can be read here'); return b; }
  trailer(v) { if (!(v instanceof Map)) return; if (v.get('Encrypt') != null) this.locked = true; if (v.get('Root') instanceof Ref) this.root = v.get('Root'); }
  obj(v) { let o = null; for (let i = 0; v instanceof Ref; i++) { if (i > 20) return null; o = this.objs.get(v.n); v = o?.v; } return o; } // the object behind a reference, with its stream
  get(v) { for (let i = 0; v instanceof Ref; i++) v = i > 20 ? null : this.objs.get(v.n)?.v; return v ?? null; }
  dict(v) { v = this.get(v); return v instanceof Map ? v : new Map(); }
  filters(d) { const f = this.get(d.get('Filter') ?? d.get('F')); return [].concat(f ?? []).map(x => this.get(x)?.n); }
  // a stream's bytes; with stop, up to the first picture filter, which is returned as `rest`
  data(o, stop) {
    if (o.from == null) return Buffer.alloc(0);
    const d = o.v, fs = this.filters(d), ps = [].concat(this.get(d.get('DecodeParms') ?? d.get('DP')) ?? []);
    let b = this.size(this.bytes.subarray(o.from, o.to));
    for (const [i, f] of fs.entries()) {
      if (stop && /^(DCT|JPX|CCITTFax|JBIG2)/.test(f)) { o.rest = f; return b; }
      if (f === 'FlateDecode' || f === 'Fl') {
        const p = this.dict(ps[i]), room = MAX_OUT - this.out;
        if (room <= 0) throw bad('this PDF unpacks to more than can be read here');
        try { b = inflateSync(b, { maxOutputLength: room, finishFlush: 2 }); } catch (e) { if (e.code === 'ERR_BUFFER_TOO_LARGE') throw bad('this PDF unpacks to more than can be read here'); return Buffer.alloc(0); } // finishFlush: a cut-off stream gives what it has
        this.size(b);
        b = unpredict(b, this.get(p.get('Predictor')), this.get(p.get('Colors')) || 1, this.get(p.get('BitsPerComponent')) || 8, Math.min(this.get(p.get('Columns')) || 1, 1e6));
      } else if (f === 'ASCIIHexDecode' || f === 'AHx') b = Buffer.from(b.toString('latin1').split('>')[0].replace(/[^0-9a-f]/gi, ''), 'hex');
      else if (f === 'ASCII85Decode' || f === 'A85') b = a85(b.toString('latin1'));
      else return Buffer.alloc(0); // a filter this reader does not have
    }
    return b;
  }
  pages() {
    const out = [], seen = new Set(), walk = (r, res, depth) => {
      const n = this.get(r); if (!(n instanceof Map) || seen.has(n) || depth > MAX_DEPTH || out.length > MAX_READ_PAGES) return;
      seen.add(n); res = n.get('Resources') ?? res;
      const kids = this.get(n.get('Kids'));
      if (Array.isArray(kids)) for (const k of kids) walk(k, res, depth + 1); else out.push({ page: n, res });
    };
    walk(this.dict(this.root ?? new Ref(this.catalog)).get('Pages'), null, 0);
    if (!out.length) for (const { v } of this.objs.values()) if (v instanceof Map && v.get('Type')?.n === 'Page') out.push({ page: v, res: v.get('Resources') }); // a broken page tree
    return out;
  }
}

// ---- fonts: codes to letters, and how wide each code is ----
const ACCENT = { grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', dieresis: '\u0308', ring: '\u030a', cedilla: '\u0327', caron: '\u030c', macron: '\u0304', ogonek: '\u0328', breve: '\u0306', dotaccent: '\u0307', hungarumlaut: '\u030b' };
const GLYPH = Object.fromEntries(`space  |exclam !|quotedbl "|numbersign #|dollar $|percent %|ampersand &|quotesingle '|quoteright ’|quoteleft ‘|parenleft (|parenright )|asterisk *|plus +|comma ,|hyphen -|period .|slash /|zero 0|one 1|two 2|three 3|four 4|five 5|six 6|seven 7|eight 8|nine 9|colon :|semicolon ;|less <|equal =|greater >|question ?|at @|bracketleft [|backslash \\|bracketright ]|asciicircum ^|underscore _|grave \`|braceleft {|bar ||braceright }|asciitilde ~|quotedblleft “|quotedblright ”|quotedblbase „|quotesinglbase ‚|guillemotleft «|guillemotright »|endash –|emdash —|bullet •|ellipsis …|fi fi|fl fl|ff ff|ffi ffi|ffl ffl|degree °|section §|paragraph ¶|copyright ©|registered ®|trademark ™|Euro €|sterling £|yen ¥|cent ¢|germandbls ß|ae æ|AE Æ|oe œ|OE Œ|oslash ø|Oslash Ø|dotlessi ı|minus −|multiply ×|divide ÷|plusminus ±|periodcentered ·|nbspace  |rupee ₹|Rupee ₹`.replace('|bar ||', '|bar \u0001|').split('|').map(x => { const i = x.indexOf(' '); return [x.slice(0, i), x.slice(i + 1).replace('\u0001', '|')]; }));
function letter(name) {
  if (name.length === 1) return name;
  if (GLYPH[name]) return GLYPH[name];
  let m = /^uni([0-9A-F]{4})/.exec(name) ?? /^u([0-9A-F]{4,6})$/.exec(name);
  if (m) { const n = parseInt(m[1], 16); return n <= 0x10ffff ? String.fromCodePoint(n) : null; }
  m = /^([A-Za-z])([a-z]+)$/.exec(name);
  if (m && ACCENT[m[2]]) return (m[1] + ACCENT[m[2]]).normalize('NFC');
  return name.includes('.') && name[0] !== '.' ? letter(name.split('.')[0]) : null;
}
const win = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)); for (const [c, [i]] of Object.entries(HIGH)) win[i] = c; // Node's own windows-1252 decoder leaves 128 to 159 as they are
const mac = Array.from({ length: 256 }, (_, i) => new TextDecoder('macintosh').decode(Uint8Array.of(i)));
const utf16 = s => { let o = ''; for (let i = 0; i + 1 < s.length; i += 2) o += String.fromCharCode(s.charCodeAt(i) << 8 | s.charCodeAt(i + 1)); return o; };
const code = s => { let n = 0; for (const c of s) n = n * 256 + c.charCodeAt(0); return n; };

function cmap(f, text) { // a ToUnicode map: codes, by their length in bytes, to text
  const map = new Map(), sizes = new Set(), lx = new Lexer(text, 0, false); let args = [];
  const set = (len, c, t) => { f.tick(); sizes.add(len); map.set(len * 2 ** 32 + c, t); };
  for (let v; (v = lx.next()) !== END;) {
    f.tick();
    if (!(v instanceof Op)) { args.push(v); if (args.length > 70_000) args = []; continue; }
    if (v.o === 'endcodespacerange') for (const a of args) if (a instanceof Str && a.s.length) sizes.add(a.s.length);
    if (v.o === 'endbfchar') for (let i = 0; i + 1 < args.length; i += 2) if (args[i] instanceof Str && args[i + 1] instanceof Str) set(args[i].s.length, code(args[i].s), utf16(args[i + 1].s));
    if (v.o === 'endbfrange') for (let i = 0; i + 2 < args.length; i += 3) {
      const [a, b, t] = args.slice(i, i + 3); if (!(a instanceof Str && b instanceof Str)) continue;
      const from = code(a.s), to = Math.min(code(b.s), from + 65_535);
      if (Array.isArray(t)) t.slice(0, to - from + 1).forEach((x, k) => x instanceof Str && set(a.s.length, from + k, utf16(x.s)));
      else if (t instanceof Str) { const u = utf16(t.s), last = u.charCodeAt(u.length - 1); for (let k = 0; k <= to - from; k++) set(a.s.length, from + k, u.slice(0, -1) + String.fromCharCode(last + k)); }
    }
    args = [];
  }
  return { map, sizes: [...sizes].filter(x => x <= 4).sort() };
}
function fontOf(f, ref) {
  const d = f.dict(ref), two = f.get(d.get('Subtype'))?.n === 'Type0', wide = new Map();
  const tu = f.obj(d.get('ToUnicode')), uni = tu?.from != null ? cmap(f, f.data(tu).toString('latin1')) : null;
  let table = win, dw = 500;
  if (two) {
    const c = f.dict([].concat(f.get(d.get('DescendantFonts')) ?? [])[0]), w = f.get(c.get('W')) ?? []; dw = f.get(c.get('DW')) ?? 1000;
    for (let i = 0; Array.isArray(w) && i < w.length;) { const a = f.get(w[i]), b = f.get(w[i + 1]); f.tick(); if (Array.isArray(b)) { f.tick(b.length); b.forEach((x, k) => wide.set(a + k, f.get(x))); i += 2; } else { const x = f.get(w[i + 2]); for (let k = a; k <= Math.min(b, a + 65_535); k++) { f.tick(); wide.set(k, x); } i += 3; } }
  } else {
    const e = f.get(d.get('Encoding')), base = (e instanceof Name ? e.n : f.get(e?.get?.('BaseEncoding'))?.n); if (base === 'MacRomanEncoding') table = mac;
    const diff = e instanceof Map ? f.get(e.get('Differences')) : null;
    if (Array.isArray(diff)) { table = [...table]; let c = 0; for (const x of diff) { const v = f.get(x); if (typeof v === 'number') c = v; else if (v instanceof Name && c < 256) table[c++] = letter(v.n); } }
    const first = f.get(d.get('FirstChar')) ?? 0; const ws = f.get(d.get('Widths')); if (Array.isArray(ws)) ws.forEach((x, i) => wide.set(first + i, f.get(x)));
    else { const n = f.get(d.get('BaseFont'))?.n ?? '', kind = /Courier/.test(n) ? 'F3' : /Bold/.test(n) ? 'F2' : 'F1'; table.forEach((c, i) => c && c >= ' ' && wide.set(i, measure(c, 1000, kind))); } // the fonts every reader has come without widths
  }
  const scale = f.get(d.get('Subtype'))?.n === 'Type3' ? Math.abs(f.get(f.get(d.get('FontMatrix'))?.[0]) || 0.001) : 0.001;
  // text -> [{ text or null, width as a share of the size, space }]
  return s => {
    const out = [], sizes = uni?.sizes.length ? uni.sizes : [two ? 2 : 1];
    for (let i = 0; i < s.length;) {
      let n = two ? 2 : 1, t;
      if (uni) for (const k of two ? sizes : [1]) { t = uni.map.get(k * 2 ** 32 + code(s.slice(i, i + k))); if (t !== undefined) { n = k; break; } }
      const c = code(s.slice(i, i + n));
      if (t === undefined) t = two ? null : table[c] ?? null;
      const w = wide.get(c); out.push({ t, w: (typeof w === 'number' ? w : dw) * scale, space: n === 1 && c === 32 });
      i += n;
    }
    return out;
  };
}

// ---- a page's content: letters with their places, then lines ----
const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const ID = [1, 0, 0, 1, 0, 0];

function pageText(f, { page, res }, fonts) {
  const bits = [], pics = []; let lost = 0, seen = 0;
  const run = (text, resources, base, depth) => {
    const R = f.dict(resources), fr = f.dict(R.get('Font')), xo = f.dict(R.get('XObject')), lx = new Lexer(text, 0, false);
    let g = { ctm: base, font: null, size: 1, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 }, stack = [], tm = ID, lm = ID, a = [];
    const move = (x, y) => { lm = mul([1, 0, 0, 1, x, y], lm); tm = lm; };
    const show = s => {
      if (!(s instanceof Str) || !g.font) return;
      let t = '', w = 0; const at = mul(mul([g.size * g.th, 0, 0, g.size, 0, g.rise], tm), g.ctm);
      f.tick(s.s.length);
      for (const c of g.font(s.s)) { seen++; if (c.t) f.tick(c.t.length); if (c.t == null) { lost++; t += '\ufffd'; } else t += c.t; w += (c.w * g.size + g.tc + (c.space ? g.tw : 0)) * g.th; }
      tm = mul([1, 0, 0, 1, w, 0], tm);
      const end = mul(tm, g.ctm), size = Math.hypot(at[2], at[3]) || 1;
      if (t) bits.push({ t, x: at[4], y: at[5], ex: end[4], ey: end[5], size, dx: at[0], dy: at[1] });
    };
    for (let v; (v = lx.next()) !== END;) {
      f.tick();
      if (!(v instanceof Op)) { a.push(v); if (a.length > 100) a.shift(); continue; }
      const n = i => (typeof a[i] === 'number' ? a[i] : 0);
      switch (v.o) {
        case 'q': if (stack.length < 200) stack.push({ ...g }); break;
        case 'Q': g = stack.pop() ?? g; break;
        case 'cm': g.ctm = mul([0, 1, 2, 3, 4, 5].map(n), g.ctm); break;
        case 'BT': tm = lm = ID; break;
        case 'Tf': { const r = fr.get(a[0]?.n), k = r instanceof Ref ? r.n : r; if (r != null && !fonts.has(k)) fonts.set(k, fontOf(f, r)); g.font = fonts.get(k) ?? null; g.size = n(1); break; }
        case 'Tc': g.tc = n(0); break; case 'Tw': g.tw = n(0); break; case 'Tz': g.th = n(0) / 100; break; case 'TL': g.tl = n(0); break; case 'Ts': g.rise = n(0); break;
        case 'Td': move(n(0), n(1)); break; case 'TD': g.tl = -n(1); move(n(0), n(1)); break; case 'T*': move(0, -g.tl); break;
        case 'Tm': tm = lm = [0, 1, 2, 3, 4, 5].map(n); break;
        case 'Tj': show(a.at(-1)); break;
        case "'": move(0, -g.tl); show(a.at(-1)); break;
        case '"': g.tw = n(0); g.tc = n(1); move(0, -g.tl); show(a.at(-1)); break;
        case 'TJ': for (const x of Array.isArray(a.at(-1)) ? a.at(-1) : []) { if (typeof x === 'number') tm = mul([1, 0, 0, 1, -x / 1000 * g.size * g.th, 0], tm); else show(x); } break;
        case 'Do': { const o = f.obj(xo.get(a[0]?.n)); if (!(o?.v instanceof Map) || o.from == null) break;
          const kind = f.get(o.v.get('Subtype'))?.n;
          if (kind === 'Image') { if (pics.length < 50) pics.push(o); } else if (kind === 'Form' && depth < 6) { const m = f.get(o.v.get('Matrix')); run(f.data(o).toString('latin1'), o.v.get('Resources') ?? resources, mul(Array.isArray(m) && m.length === 6 ? m.map(x => f.get(x) || 0) : ID, g.ctm), depth + 1); }
          break; }
        case 'BI': { const e = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g; e.lastIndex = lx.at; lx.at = e.exec(text) ? e.lastIndex : text.length; break; } // a small picture inside the content
      }
      a = [];
    }
  };
  const c = f.get(page.get('Contents'));
  run((Array.isArray(c) ? c : [page.get('Contents')]).map(r => { const o = f.obj(r); return o ? f.data(o).toString('latin1') : ''; }).join('\n'), res, ID, 0);
  // next to each other on the line: joined, with a space where there is a gap; anywhere else: a new line
  let out = '', p = null;
  for (const b of bits) {
    if (p) {
      const len = Math.hypot(p.dx, p.dy) || 1, ux = p.dx / len, uy = p.dy / len, x = b.x - p.ex, y = b.y - p.ey, along = x * ux + y * uy, off = Math.abs(y * ux - x * uy), size = Math.max(p.size, b.size);
      if (off > size * 0.5 || along < -size * 1.5) out += off > size * 2 ? '\n\n' : '\n';
      else if (along > size * 1.5) out += '\t'; else if (along > size * 0.16 && !/\s/.test(p.t.at(-1) + b.t[0])) out += ' ';
    }
    out += b.t; p = b;
  }
  return { text: out.replace(/[\0-\x08\x0b-\x1f]/g, '').replace(/[\ufb00-\ufb06]/g, c => c.normalize('NFKC')).split('\n').map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim(), pics, lost: lost > seen * 0.2 };
}

// The largest picture of a page, as a file a model can look at: a JPEG as it is, plain pixels as a PNG. null for the fax formats.
function picture(f, pics) {
  const area = o => (f.get(o.v.get('Width')) || 0) * (f.get(o.v.get('Height')) || 0);
  const o = pics.filter(o => area(o) >= 40_000).sort((a, b) => area(b) - area(a))[0];
  if (!o) return null;
  const w = f.get(o.v.get('Width')), h = f.get(o.v.get('Height')), bits = f.get(o.v.get('BitsPerComponent')) ?? (f.get(o.v.get('ImageMask')) ? 1 : 8), b = f.data(o, true);
  if (o.rest) return o.rest.startsWith('DCT') ? { mime: 'image/jpeg', data: Buffer.from(b) } : null;
  let cs = f.get(o.v.get('ColorSpace')), n = 1, pal = null; const name = x => f.get(Array.isArray(x) ? x[0] : x)?.n;
  if (name(cs) === 'Indexed') { const t = f.get(cs[3]); pal = t instanceof Str ? Buffer.from(t.s, 'latin1') : f.obj(cs[3]) ? f.data(f.obj(cs[3])) : null; if (!pal || pal.length % 3) return null; }
  else if (name(cs) === 'ICCBased') n = f.get(f.dict(cs[1]).get('N')) ?? 3; else n = { DeviceRGB: 3, CalRGB: 3, DeviceGray: 1, CalGray: 1 }[name(cs)] ?? (cs == null ? 1 : 0);
  const row = Math.ceil(w * n * bits / 8);
  if (![1, 3].includes(n) || ![1, 2, 4, 8].includes(bits) || (n === 3 && bits !== 8) || b.length < row * h) return null;
  const raw = Buffer.alloc((row + 1) * h), flip = f.get([].concat(f.get(o.v.get('Decode')) ?? [])[0]) === 1 && n === 1 && !pal;
  for (let y = 0; y < h; y++) { b.copy(raw, y * (row + 1) + 1, y * row, (y + 1) * row); }
  if (flip) for (let i = 0; i < raw.length; i++) if (i % (row + 1)) raw[i] ^= 255;
  const chunk = (t, d) => { const x = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc32(x)); return Buffer.concat([l, x, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = bits; ih[9] = pal ? 3 : n === 3 ? 2 : 0;
  return { mime: 'image/png', data: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), ...(pal ? [chunk('PLTE', pal.subarray(0, 768))] : []), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]) };
}

// -> { pages: [{ text, image?, unread? }] }. image: a page with no text and one big picture. unread: why a page came out empty.
export function readPdf(bytes) {
  if (bytes.length > MAX_PDF_BYTES) throw Object.assign(new Error(`this PDF is ${bytes.length} bytes; the limit is ${MAX_PDF_BYTES} bytes (5 MB)`), { status: 413, code: 'payload_too_large' });
  if (!bytes.subarray(0, 1024).includes('%PDF-')) throw bad('this is not a PDF file');
  let f, list;
  const safe = fn => { try { return fn(); } catch (e) { if (e.status) throw e; throw bad('this PDF is damaged and cannot be read'); } };
  safe(() => { f = new File(bytes); list = f.pages(); });
  if (!list.length) throw bad('this PDF has no pages that can be read');
  if (list.length > MAX_READ_PAGES) throw Object.assign(new Error(`this PDF has more than ${MAX_READ_PAGES} pages: send the part you need`), { status: 413, code: 'payload_too_large' });
  const fonts = new Map();
  return { pages: list.map(p => safe(() => {
    const { text, pics, lost } = pageText(f, p, fonts);
    if (text && !lost) return { text };
    const image = picture(f, pics);
    return image ? { text: '', image } : { text: lost ? '' : text, ...((lost || pics.length) && { unread: lost ? 'its letters cannot be told apart: the font has no list of them' : 'it is a picture in a format this reader does not have' }) };
  })) };
}

// One text for a model to read: every page under its number, and a line in place of a page that could not be read.
export const asText = (pages, only) => pages.map((p, i) => only && !only.has(i) ? '' : `[page ${i + 1} of ${pages.length}]\n${p.text || `(no text: ${p.image ? 'this page is a scan, a picture of text' : p.unread ?? 'the page is empty'})`}`).filter(Boolean).join('\n\n');
