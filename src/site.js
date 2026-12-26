// Renders the website pages: shared header and footer, the name from brand.js, and the measured benchmark
// figures read from BENCH.md. A figure that was never measured renders as "not measured", never as a guess.
import { readFileSync, existsSync } from 'node:fs';
import { NAME, TAGLINE, SLUG } from './brand.js';

const pub = f => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
// 1234567 -> 1,234,567 (counts and dollar amounts; dates, decimals and ids untouched)
export const group = s => String(s).replace(/(?<![\d.,\-])\d{4,}(?![\d,\-])/g, n => Number(n).toLocaleString('en-US'));
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const BENCH = new URL('../BENCH.md', import.meta.url);
const COLS = ['requests', 'failed', 'cache', 'escalation', 'tokens_in', 'tokens_out', 'actual', 'list', 'savings', 'per_ticket', 'per_pr'];

// The fast-mode section of BENCH.md: {date, provider, baseline, rows: {support_answer: {cache: '70.1%', ...}, overall: {...}}}
export function benchFacts(md = existsSync(BENCH) ? readFileSync(BENCH, 'utf8') : '') {
  const i = md.indexOf('<!-- bench:fast -->'), j = md.indexOf('<!-- /bench:fast -->');
  if (i < 0 || j < i) return null;
  const sec = md.slice(i, j), rows = {};
  for (const line of sec.split('\n').filter(l => /^\| \S/.test(l) && !/^\| Task type|^\|---/.test(l))) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim().replace(/\*\*/g, ''));
    if (cells.length >= 12) {
      const r = Object.fromEntries(COLS.map((c, k) => [c, cells[k + 1]]));
      r.answered = String(+r.requests - +r.failed);
      rows[cells[0].replace(/\./g, '_')] = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, group(v)]));
    }
  }
  if (!rows.overall) return null;
  return { date: /## Mode: fast \(([\d-]+)\)/.exec(sec)?.[1], provider: /- Provider: (\S+)/.exec(sec)?.[1],
    baseline: /- Baseline: (\S+)/.exec(sec)?.[1], rows };
}

// One BENCH.md section as HTML: bullets, tables (numbers grouped, right-aligned), paragraphs, and the long
// "Failed requests" list folded into <details>. Text is escaped first; only **bold** and `code` become markup.
const inline = s => group(esc(s)).replace(/(\w)&#39;(\w)/g, '$1’$2').replace(/&#34;([^&]*?)&#34;/g, '“$1”').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
export function benchSection(md, mode) {
  const i = md.indexOf(`<!-- bench:${mode} -->`), j = md.indexOf(`<!-- /bench:${mode} -->`);
  if (i < 0 || j < i) return '<p>This mode has not been run yet.</p>';
  const out = [];
  let fold = null;
  // The saving column stays in BENCH.md but not on the page: these runs did not record the share of answers that failed their check.
  const sec = md.slice(i, j).replace('Savings = (baseline cost - actual) / baseline cost. ', '').replace(/and showed [\d.]+% savings; that figure is withdrawn/, 'and showed a saving that is withdrawn');
  for (const block of sec.split(/\n\s*\n/).map(b => b.trim()).filter(b => b && !b.startsWith('<!--'))) {
    const lines = block.split('\n').filter(l => !l.startsWith('<!--'));
    if (lines[0].startsWith('## ')) { out.push(`<p class="note">${inline(lines[0].slice(3))}</p>`); lines.shift(); if (!lines.length) continue; }
    if (lines.every(l => l.startsWith('- '))) {
      const ul = `<ul>${lines.map(l => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
      out.push(fold ? `<details><summary>${fold}</summary>${ul}</details>` : ul);
      fold = null;
    } else if (lines[0].startsWith('|')) {
      const drop = lines[0].split('|').slice(1, -1).findIndex(c => c.trim() === 'Savings');
      const cells = l => l.split('|').slice(1, -1).map(c => c.trim()).filter((c, k) => k !== drop);
      const [head, , ...body] = lines;
      const num = v => /^(-|\$?[+-]?[\d.,]+%?( (of|to|\/) [+-]?[\d.,]+%?)?( \([^)]*\))?)$/.test(v) ? ' class="n"' : '';
      out.push(`<div class="wrap"><table class="data"><thead><tr>${cells(head).map((h, k) => `<th scope="col"${k ? ' class="n"' : ''}>${inline(h)}</th>`).join('')}</tr></thead><tbody>` +
        body.map(r => `<tr${/^\| \*\*/.test(r) ? ' class="total"' : ''}>${cells(r).map(v => `<td${num(v)}>${inline(v.replace(/\*\*/g, ''))}</td>`).join('')}</tr>`).join('') + '</tbody></table></div>');
    } else if (/^Failed requests/.test(block) && lines.length === 1) {
      fold = inline(block.replace(/:$/, ''));
    } else out.push(`<p>${inline(lines.join(' '))}</p>`);
  }
  return out.join('\n');
}

const EVAL = new URL('../EVAL.md', import.meta.url);
const ROUTE = { 'home.html': '/', 'models.html': '/models', 'setup.html': '/setup', 'benchmark.html': '/benchmark', 'privacy.html': '/privacy', 'dashboard.html': '/dashboard', 'chat.html': '/chat', 'docs.html': '/docs' };
export function renderPage(file, md) {
  const b = benchFacts(md), vars = { NAME, TAGLINE, SLUG };
  if (b) {
    Object.assign(vars, { 'bench.date': b.date, 'bench.provider': b.provider, 'bench.baseline': b.baseline });
    for (const [t, r] of Object.entries(b.rows)) for (const [c, v] of Object.entries(r)) if (v && v !== '-') vars[`bench.${t}.${c}`] = v;
  }
  // <!-- if:bench --> blocks show only with a fast section in BENCH.md, <!-- if:nobench --> only without one
  const page = pub(file).replace(/<!-- if:(no)?bench -->([\s\S]*?)<!-- \/if:(?:no)?bench -->/g, (m, no, body) => !!no === !b ? body : '');
  const header = pub('partials/header.html').replace(new RegExp(`(<nav[\\s\\S]*?)href="${ROUTE[file]}"`), '$1href="' + ROUTE[file] + '" aria-current="page"');
  const doc = md ?? (existsSync(BENCH) ? readFileSync(BENCH, 'utf8') : '');
  return page.replace(/\{\{benchsection\.(\w+)\}\}/g, (m, mode) => benchSection(doc, mode)).replace(/\{\{evalsection\.(\w+)\}\}/g, (m, mode) => benchSection(existsSync(EVAL) ? readFileSync(EVAL, 'utf8') : '', mode)).replace('{{HEADER}}', header).replace('{{FOOTER}}', pub('partials/footer.html'))
    .replace(/\{\{([\w.]+)\}\}/g, (m, k) => k in vars ? esc(vars[k]) : k.startsWith('bench.') ? 'not measured' : m);
}

// Static files under public/assets: fonts, the stylesheet, licences. Nothing outside that folder.
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' };
export function asset(pathname) {
  const rel = decodeURIComponent(pathname.slice('/assets/'.length));
  const type = TYPES[/\.[a-z0-9]+$/.exec(rel)?.[0]];
  if (!type || !/^[\w./-]+$/.test(rel) || rel.split('/').includes('..')) return null;
  const url = new URL(`../public/assets/${rel}`, import.meta.url);
  if (!existsSync(url)) return null;
  return { type, body: readFileSync(url), cache: rel.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'public, max-age=300' };
}
