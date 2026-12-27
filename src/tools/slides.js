// Slides (.pptx) from the same Markdown as pdf.js: a first or second level heading, or a rule, starts a slide, and what does
// not fit goes on to the next one. Tables stay tables that can be edited; a chart is drawn as shapes.
import { parse, plain, titleOf, draw, bad } from './markup.js';
import { measure } from './pdf.js';
import { zip } from './zip.js';
import { NAME } from '../brand.js';

const W = 960, H = 540, X = 48, TOP = 112, FULL = W - 2 * X, BOTTOM = 492, MAX_SLIDES = 200;
const INK = '141413', SOFT = '5F5E5A', FONT = 'Arial', MONO = 'Courier New';
const e = v => Math.round(v * 12700); // points to the format's unit
const esc = s => s.replace(/[\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const hex = c => c.slice(1).toUpperCase();
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const fill = c => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
const run = (r, size, color = INK, bold = false) => `<a:r><a:rPr lang="en-US" sz="${Math.round(size * 100)}"${bold || r.bold ? ' b="1"' : ''}>${fill(color)}<a:latin typeface="${r.mono ? MONO : FONT}"/><a:cs typeface="${r.mono ? MONO : FONT}"/></a:rPr><a:t>${esc(r.text)}</a:t></a:r>`;
const para = (runs, size, { props = '', attrs = '', color, bold, after = 8 } = {}) => `<a:p><a:pPr${attrs}><a:spcAft><a:spcPts val="${after * 100}"/></a:spcAft>${props || '<a:buNone/>'}</a:pPr>${runs.map(r => run(r, size, color, bold)).join('')}</a:p>`;
const xfrm = (x, y, w, h, t = 'a') => `<${t}:xfrm><a:off x="${e(x)}" y="${e(y)}"/><a:ext cx="${e(w)}" cy="${e(h)}"/></${t}:xfrm>`;
const rect = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';

// Cuts runs where the text would pass `lines` lines, at a space when there is one
function cut(runs, lines, w, size) {
  const out = [[]]; let left = lines * w * 0.94;
  for (const r of runs) for (let word of r.text.split(/(?<= )/)) while (word) {
    let k = 0, n = 0;
    for (const ch of word) { n += measure(ch, size, r.mono ? 'F3' : r.bold ? 'F2' : 'F1'); if (n > w && k) break; k += ch.length; }
    if (n > left && out.at(-1).length) { out.push([]); left = lines * w * 0.94; continue; }
    const last = out.at(-1).at(-1), part = word.slice(0, k);
    if (last && last.mono === r.mono && last.bold === r.bold) last.text += part; else out.at(-1).push({ ...r, text: part });
    left -= n; word = word.slice(k);
  }
  return out;
}
const linesOf = (runs, w, size) => Math.max(1, Math.ceil(runs.reduce((n, r) => n + measure(r.text, size, r.mono ? 'F3' : r.bold ? 'F2' : 'F1'), 0) / (w * 0.94)));

export function makeSlides(text, { title, strict = false } = {}) {
  const blocks = parse(text, { strict }), name = titleOf(blocks, title), slides = [];
  let s, y, id, box = null;
  const slide = (head, big = false) => {
    if (slides.length >= MAX_SLIDES) throw bad(`this text fills more than ${MAX_SLIDES} slides`, 413, 'payload_too_large');
    s = { head, big, shapes: [] }; slides.push(s); y = TOP; id = 3; box = null;
  };
  const next = () => slide(s.head.replace(/ \(continued\)$/, '') + (s.head ? ' (continued)' : ''));
  const shape = (nm, x, top, w, h, geom, look, body = '', descr = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="${nm}"${descr && ` descr="${esc(descr)}"`}/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(x, top, w, h)}${geom}${look}</p:spPr>${body}</p:sp>`;
  const words = (nm, x, top, w, h, paras, anchor = 't') => `<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="${nm}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(x, top, w, h)}${rect}<a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
  const close = () => { if (box) s.shapes.push(words('Text', X, box.y, FULL, y - box.y, box.paras.join(''))); box = null; };
  // text of one block joins the text box above it; it goes on over as many slides as it needs
  const say = (runs, size, opt = {}, indent = 0) => {
    const lead = size * 1.2, w = FULL - indent, after = opt.after ?? 8;
    for (const piece of cut(runs, Math.floor((BOTTOM - TOP) / lead), w, size)) {
      const h = linesOf(piece, w, size) * lead + after;
      if (y + h - after > BOTTOM + 1) { close(); next(); }
      box ??= { y, paras: [] };
      box.paras.push(para(piece, size, opt)); y += h;
    }
  };
  const first = blocks[0], second = blocks[1], opener = title && !(first.t === 'h' && plain(first.runs) === name) ? { head: name } // a title slide: from the title given, or a lone first heading
    : first.t === 'h' && first.level === 1 && blocks.length > 2 && (second.t === 'h' || (second.t === 'p' && plain(second.runs).length < 200 && ['h', 'rule'].includes(blocks[2].t))) ? { head: plain(first.runs), sub: second.t === 'p' ? second.runs : null, used: second.t === 'p' ? 2 : 1 } : null;
  if (opener) { slide(opener.head, true); if (opener.sub) s.shapes.push(words('Subtitle', X, 290, FULL, 120, para(opener.sub, 22, { color: SOFT }))); blocks.splice(0, opener.used ?? 0); s = null; }
  for (const b of blocks) {
    if (b.t === 'h' && b.level <= 2) { if (s) close(); const t = plain(b.runs); slide(t.slice(0, 200)); if (t.length > 200) say([{ text: t.slice(200) }], 18); continue; } // no title is longer than 200 characters
    if (b.t === 'rule') { if (s) close(); s = null; continue; }
    if (!s) slide('');
    if (b.t === 'h') say(b.runs, 20, { bold: true, after: 6 });
    else if (b.t === 'p') say(b.runs, 18);
    else if (b.t === 'quote') say(b.runs, 18, { color: SOFT, attrs: ' marL="228600"' }, 18);
    else if (b.t === 'li') {
      const pad = 22 + 22 * b.depth, num = /^(\d+)([.)])$/.exec(b.mark);
      say(b.runs, 18, { attrs: ` marL="${e(pad)}" indent="${e(-22)}"`, props: num ? `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabic${num[2] === '.' ? 'Period' : 'ParenR'}" startAt="${Math.max(1, Number(num[1]))}"/>` : '<a:buFont typeface="Arial"/><a:buChar char="•"/>', after: 6 }, pad);
    } else if (b.t === 'code') { for (const l of b.lines) say([{ text: l || ' ', mono: true }], 13, { after: 0 }); y += 8; }
    else if (b.t === 'chart') {
      close(); const h = 300, k = 1.5; // 8-point chart text becomes 12
      if (y + h > BOTTOM) next();
      const at = y, c = b.chart, gid = id++, inner = draw(c, FULL / k, h / k, (t, z) => measure(t, z)).map(d => {
        if (d.k === 'rect') return shape('Bar', X + d.x * k, at + d.y * k, d.w * k, d.h * k, rect, fill(hex(d.color)) + '<a:ln><a:noFill/></a:ln>');
        if (d.k === 'text') { const w = measure(d.text, d.size, d.bold ? 'F2' : 'F1') * k + 12, x = X + d.x * k - (d.align === 'right' ? w : d.align === 'center' ? w / 2 : 0), sz = d.size * k;
          return words('Label', x, at + d.y * k - sz, w, sz * 1.25, `<a:p><a:pPr algn="${{ left: 'l', right: 'r', center: 'ctr' }[d.align]}"/>${run({ text: d.text }, sz, hex(d.color), d.bold)}</a:p>`).replace('wrap="square"', 'wrap="none"'); }
        if (d.k === 'poly') { // a freeform shape: the Mac's previewer leaves out the built-in pie shape
          const xs = d.pts.map(p => p[0]), ys = d.pts.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = (Math.max(...xs) - x0) * k, hh = (Math.max(...ys) - y0) * k;
          const pts = d.pts.map(([a, z], i) => { const tag = i ? 'lnTo' : 'moveTo'; return `<a:${tag}><a:pt x="${e((a - x0) * k)}" y="${e((z - y0) * k)}"/></a:${tag}>`; }).join('');
          return shape('Slice', X + x0 * k, at + y0 * k, w, hh, `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="${e(w)}" h="${e(hh)}">${pts}<a:close/></a:path></a:pathLst></a:custGeom>`, fill(hex(d.color)) + '<a:ln><a:noFill/></a:ln>');
        }
        return d.pts.slice(1).map(([x1, y1], i) => { const [x0, y0] = d.pts[i]; // each piece of a line is a line of its own: every viewer draws those
          return shape('Line', X + x0 * k, at + Math.min(y0, y1) * k, (x1 - x0) * k, Math.abs(y1 - y0) * k, '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>', `<a:ln w="${e(d.width * k)}" cap="rnd">${fill(hex(d.color))}</a:ln>`).replace('<a:xfrm>', y1 < y0 ? '<a:xfrm flipV="1">' : '<a:xfrm>'); }).join('');
      }).join('');
      const says = `${c.type} chart${c.title && ': ' + c.title}. ` + c.series.map(v => (v.name && v.name + ': ') + v.values.map((n, i) => `${c.labels[i]} ${n}`).join(', ')).join('; ');
      // one group, except a pie: the Mac's previewer leaves out freeform shapes inside a group
      s.shapes.push(c.type === 'pie' ? inner.replace('name="Slice"', `name="Slice" descr="${esc(says.slice(0, 2000))}"`) : `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${gid}" name="Chart" descr="${esc(says.slice(0, 2000))}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${e(X)}" y="${e(at)}"/><a:ext cx="${e(FULL)}" cy="${e(h)}"/><a:chOff x="${e(X)}" y="${e(at)}"/><a:chExt cx="${e(FULL)}" cy="${e(h)}"/></a:xfrm></p:grpSpPr>${inner}</p:grpSp>`);
      y += h + 14;
    } else if (b.t === 'table') {
      close(); const size = 14, lead = size * 1.2, cols = b.rows[0].length;
      const ask = Array.from({ length: cols }, (_, c) => Math.min(340, Math.max(40, ...b.rows.map(r => measure(plain(r[c]), size, 'F2'))) + 24)), sum = ask.reduce((a, x) => a + x, 0), w = ask.map(x => x * FULL / sum);
      const row = (r, head) => { const h = Math.max(...r.map((c, i) => linesOf(c, w[i] - 16, size))) * lead + 12;
        return { h, xml: `<a:tr h="${e(h)}">${r.map(c => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${c.length ? para(c, size, { bold: head, after: 0 }) : `<a:p><a:endParaRPr lang="en-US" sz="${size * 100}"/></a:p>`}</a:txBody><a:tcPr marL="${e(8)}" marR="${e(8)}" marT="${e(6)}" marB="${e(6)}"><a:lnL w="0"><a:noFill/></a:lnL><a:lnR w="0"><a:noFill/></a:lnR><a:lnT w="0"><a:noFill/></a:lnT><a:lnB w="9525">${fill('D9D8D2')}</a:lnB>${head ? fill('F0EFE9') : '<a:noFill/>'}</a:tcPr></a:tc>`).join('')}</a:tr>` }; };
      const most = Math.floor((BOTTOM - TOP) * 0.7 / lead), head = row(b.rows[0].map((c, i) => cut(c, 4, w[i] - 16, size)[0] ?? []), true); let got = [head], h = head.h;
      const put = () => { s.shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id++}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(X, y, FULL, h, 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${w.map(x => `<a:gridCol w="${e(x)}"/>`).join('')}</a:tblGrid>${got.map(r => r.xml).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`); y += h + 14; };
      for (const r of b.rows.slice(1)) {
        const parts = r.map((c, i) => c.length ? cut(c, most, w[i] - 16, size) : [[]]); // a cell longer than a slide goes on in a row of its own
        for (let k = 0; k < Math.max(...parts.map(p => p.length)); k++) {
          const x = row(parts.map(p => p[k] ?? []), false);
          if (y + h + x.h > BOTTOM) { if (got.length > 1) put(); next(); got = [head]; h = head.h; }
          got.push(x); h += x.h;
        }
      }
      if (y + h > BOTTOM) next();
      put();
    }
  }
  if (s) close();

  const rels = list => XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([t, target], i) => `<Relationship Id="rId${i + 1}" Type="${t.startsWith('http') ? t : 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + t}" Target="${target}"/>`).join('')}</Relationships>`;
  const root = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
  const heading = (body, place = '') => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${place}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`;
  const sized = (t, size, lines, w) => { while (size > 12 && linesOf([{ text: t, bold: true }], w, size) > lines) size -= 2; return size; };
  const files = {
    '[Content_Types].xml': XML + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`,
    '_rels/.rels': rels([['officeDocument', 'ppt/presentation.xml'], ['http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml']]),
    'docProps/core.xml': XML + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(name)}</dc:title><dc:creator>${NAME}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`,
    'ppt/presentation.xml': XML + `<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${e(W)}" cy="${e(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels([['slideMaster', 'slideMasters/slideMaster1.xml'], ['theme', 'theme/theme1.xml'], ...slides.map((_, i) => ['slide', `slides/slide${i + 1}.xml`])]),
    'ppt/slideMasters/slideMaster1.xml': XML + `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr>${fill('FFFFFF')}<a:effectLst/></p:bgPr></p:bg><p:spTree>${root}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(X, 32, FULL, 64)}${rect}</p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="2800" b="1">${fill(INK)}<a:latin typeface="${FONT}"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml': XML + `<p:sldLayout ${NS} type="titleOnly"><p:cSld name="Title Only"><p:spTree>${root}${heading('<a:p><a:r><a:rPr lang="en-US"/><a:t>Title</a:t></a:r></a:p>')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/theme/theme1.xml': XML + `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Plain"><a:themeElements><a:clrScheme name="Plain">${Object.entries({ dk1: INK, lt1: 'FFFFFF', dk2: SOFT, lt2: 'F0EFE9', accent1: '42722A', accent2: '2F6DB5', accent3: 'C9791B', accent4: '8A4FA3', accent5: '5B6770', accent6: 'B23A48', hlink: '2F6DB5', folHlink: '8A4FA3' }).map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join('')}</a:clrScheme><a:fontScheme name="Plain">${['major', 'minor'].map(k => `<a:${k}Font><a:latin typeface="${FONT}"/><a:ea typeface=""/><a:cs typeface=""/></a:${k}Font>`).join('')}</a:fontScheme><a:fmtScheme name="Plain"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map(w => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  };
  slides.forEach((x, i) => {
    const head = x.head ? heading(`<a:p><a:r><a:rPr lang="en-US" sz="${100 * sized(x.head, x.big ? 44 : 28, 2, FULL)}"/><a:t>${esc(x.head)}</a:t></a:r></a:p>`, x.big ? xfrm(X, 150, FULL, 120) : '') : '';
    id = 9000; const no = i || !x.big ? words('Slide number', W - X - 60, H - 34, 60, 14, `<a:p><a:pPr algn="r"/>${run({ text: String(i + 1) }, 10, SOFT)}</a:p>`) : '';
    files[`ppt/slides/slide${i + 1}.xml`] = XML + `<p:sld ${NS}><p:cSld><p:spTree>${root}${head}${x.shapes.join('')}${no}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels([['slideLayout', '../slideLayouts/slideLayout1.xml']]);
  });
  return { body: zip(files), title: name, pages: slides.length };
}
