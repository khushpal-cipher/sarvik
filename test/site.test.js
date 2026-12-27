// The website: every page renders with the name from brand.js, no external request, and only measured figures.
import { base, close } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAME } from '../src/brand.js';
import { evalPage, loadTasks } from '../scripts/eval.mjs';
import { benchFacts, renderPage, group } from '../src/site.js';

test.after(close);
const PAGES = ['/', '/models', '/setup', '/benchmark', '/privacy', '/dashboard', '/usage', '/chat', '/orgs', '/join', '/device'];
const get = async p => { const r = await fetch(base + p); return { r, html: await r.text() }; };

test('every page: 200, the name in title and H1, one H1, nothing left unfilled, no external request', async () => {
  for (const p of PAGES) {
    const { r, html } = await get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].includes(NAME), `${p}: title carries the name`);
    assert.equal(html.match(/<h1[\s>]/g).length, 1, `${p}: one H1`);
    assert.ok(/<h1[^>]*>([^<]*)/.exec(html)[1].includes(NAME), `${p}: H1 carries the name`);
    assert.doesNotMatch(html, /\{\{[\w.]+\}\}|\{\{HEADER\}\}/, `${p}: no placeholder left`);
    assert.doesNotMatch(html, /(src|href)=["']?(https?:)?\/\//, `${p}: no external script, style, font or image`);
  }
});

test('site pages: title under 60 characters, description 150 to 160', async () => {
  for (const p of ['/', '/models', '/setup', '/benchmark', '/privacy']) {
    const { html } = await get(p);
    assert.ok(/<title>([^<]*)</.exec(html)[1].length <= 60, `${p}: title length`);
    const d = /name="description" content="([^"]*)"/.exec(html)[1].length;
    assert.ok(d >= 150 && d <= 160, `${p}: description is ${d} characters`);
  }
});

test('the homepage shows only figures measured in BENCH.md, and labels the example', async () => {
  const { html } = await get('/');
  const b = benchFacts();
  assert.ok(b, 'BENCH.md has a fast-mode section');
  for (const k of ['requests', 'failed', 'cache', 'actual', 'list', 'per_ticket', 'per_pr'])
    assert.ok(html.includes(`>${b.rows.overall[k]}<`), `overall ${k} = ${b.rows.overall[k]} is on the page`);
  assert.ok(html.includes(`>${b.rows.support_answer.cache}<`));
  assert.ok(html.includes(`>${b.rows.dev_review.escalation}<`));
  assert.doesNotMatch(html, /not measured/);
  const graded = passedRows();
  assert.ok(graded.length, 'EVAL.md has a finished model');
  for (const c of graded.flat()) assert.ok(html.includes(`>${c}<`), `${c} from EVAL.md is on the page`);
  // every number on the page outside the example block, the code samples and the measured set is a red flag
  const allowed = new Set(Object.values(b.rows).flatMap(r => Object.values(r)).concat([b.date], graded.flat().flatMap(c => c.split(/ (?:of|to) /))));
  let visible = html.replace(/<script[\s\S]*?<\/script>|<head>[\s\S]*?<\/head>|<pre>[\s\S]*?<\/pre>|<[^>]+>/g, ' ').replaceAll(b.date, ' ').replace(/95% range/g, ' ');
  for (const [m] of graded) visible = visible.replaceAll(m, ' '); // a model's name has figures of its own
  // allowed besides the measured set: Node 24 (the requirement), tier numbers, and the cache's seven-day TTL in words
  const stray = [...visible.matchAll(/\$?\d[\d,.]*%?/g)].map(m => m[0].replace(/[.,]$/, '')).filter(n => !allowed.has(n) && n !== '24');
  assert.deepEqual(stray.filter(n => !/^\d$/.test(n)), [], 'no number that was not measured');
  assert.match(html, /example/i);
  assert.match(html, /\(example\)/);
  const fetched = [...html.matchAll(/fetch\(['"]([^'"]+)/g)].map(m => m[1]);
  assert.deepEqual(fetched, ['/api/config']);
});

// item 79: the pages show the figures of EVAL.md, and EVAL.md is what the stored answers give
const EVAL = readFileSync(new URL('../EVAL.md', import.meta.url), 'utf8');
const passedRows = () => /<!-- bench:passed -->([\s\S]*?)<!-- \/bench:passed -->/.exec(EVAL)[1].trim().split('\n').slice(2).map(l => l.split('|').slice(1, -1).map(c => c.trim()));
test('EVAL.md is what the stored answers give today, and the benchmark page shows each of its figures', async () => {
  assert.equal(await evalPage(loadTasks()), EVAL, 'run node scripts/eval.mjs --report --write');
  const { html } = await get('/benchmark'), text = html.replace(/<[^>]+>/g, ' ').replaceAll(',', '');
  for (const l of EVAL.split('\n').filter(l => /^\| /.test(l))) for (const c of l.split('|').slice(1, -1)) assert.ok(text.includes(c.trim().replace(/[*,]/g, '')), `${c} is on the page`);
});

test('assets: the stylesheet and fonts are served locally; nothing outside public/assets', async () => {
  const css = await fetch(base + '/assets/site.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  const font = await fetch(base + '/assets/fonts/inter-tight-latin-500-normal.woff2');
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.match(font.headers.get('cache-control'), /immutable/);
  for (const p of ['/assets/../src/server.js', '/assets/%2e%2e/models.json', '/assets/fonts/none.woff2', '/assets/x.js'])
    assert.equal((await fetch(base + p)).status, 404, p);
});

test('no page prints a saving percentage, and the dashboard shows the unchecked share next to the list price', async () => {
  const b = benchFacts();
  const measured = new Set(Object.values(b.rows).map(r => r.savings).filter(s => s !== '0.0%'));
  for (const p of ['/', '/benchmark']) {
    const { html } = await get(p);
    const day = html.slice(Math.max(0, html.indexOf('id="h-read"'))); // the graded tables above it have pass rates that can be the same figure
    for (const s of measured) assert.ok(!day.includes(`>${s}<`), `${p} shows the saving ${s}`);
    assert.doesNotMatch(html, /<th[^>]*>(Savings|saving)/i, p);
    assert.match(html, /not compared|no answer was compared/, p);
  }
  const { html } = await get('/dashboard');
  assert.doesNotMatch(html, /saving_pct|Total saved/);
  assert.match(html, /unverified_spend_pct/);
  assert.match(html, /quality was not compared/);
});

test('README and setup give the Claude Code and Codex settings that were run', async () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8'), { html } = await get('/setup');
  for (const s of [readme, html]) {
    assert.match(s, /ANTHROPIC_CUSTOM_HEADERS=("|&quot;)x-\w+-tool-search: 1/);
    assert.match(s, /model_provider = "gateway"/);
    assert.match(s, /http_headers = \{ "x-\w+-tool-search" = "1" \}/);
    assert.doesNotMatch(s, /[Nn]ot supported yet|--tools "Bash/);
  }
  for (const p of ['/', '/setup']) assert.doesNotMatch((await get(p)).html, /nothing (to install )?from npm/i, p);
});

test('the hero states counts, date and the list-price basis next to the cost; no claim that every answer is cheaper', async () => {
  const { html } = await get('/');
  const b = benchFacts().rows.overall;
  assert.doesNotMatch(html, /every AI answer cheaper/);
  const receipt = /<article class="receipt"[\s\S]*?<\/article>/.exec(html)[0];
  assert.match(receipt, /estimated at list prices/);
  assert.ok(receipt.includes(`${b.answered} answered, ${b.failed} failed`));
  assert.match(receipt, /a first measurement, not a final one/);
});

test('no fast section in BENCH.md: the hero says so plainly instead of showing "not measured" figures', () => {
  const html = renderPage('home.html', '');
  const receipt = /<article class="receipt"[\s\S]*?<\/article>/.exec(html)[0];
  assert.match(receipt, /No benchmark run yet/);
  assert.doesNotMatch(receipt, /not measured/);
  assert.equal(html.match(/<article class="receipt"/g).length, 1);
});

test('counts and dollar amounts get thousands separators; dates, decimals and percentages do not', () => {
  assert.equal(group('485982'), '485,982');
  assert.equal(group('$12483.2917'), '$12,483.2917');
  assert.equal(group('$0.1319'), '$0.1319');
  assert.equal(group('2026-12-15'), '2026-12-15');
  assert.equal(group('78.7%'), '78.7%');
  assert.equal(group('300'), '300');
});

test('P2 and P4: no page says a form check proves quality, and no example shows a saving on an unchecked answer', async () => {
  const pages = await Promise.all(['/', '/models', '/benchmark', '/setup', '/docs', '/docs/chat-completions'].map(async p => [p, (await get(p)).html.replace(/<[^>]+>/g, '').replace(/&(quot|#34);/g, '"')]));
  for (const [p, text] of [...pages, ['README', readFileSync(new URL('../README.md', import.meta.url), 'utf8')]]) {
    assert.doesNotMatch(text, /that passes (a|the) quality check/, p);
    for (const [block] of text.matchAll(/"gate": \{[\s\S]{0,300}?"saved_usd": [\d.]+/g)) if (!/"correct_checked": true/.test(block)) assert.match(block, /"saved_usd": 0$/, p);
  }
});

// item 112. That the delete and the export do what the page says is in erase.test.js.
test('the privacy page: linked from every page, the times the code keeps, how to delete, and nothing about where it is hosted', async () => {
  const text = (await get('/privacy')).html.replace(/<head>[\s\S]*?<\/head>|<footer[\s\S]*?<\/footer>|<[^>]+>/g, ' ');
  assert.match((await get('/')).html, /href="\/privacy"/);
  const kept = readFileSync(new URL('../src/semcache.js', import.meta.url), 'utf8');
  assert.match(kept, /TTL = 7 \* 24 \* 3600 \* 1000/); assert.match(text, /7 days/);
  assert.match(kept, /idempotency where created<=\?'\)\.run\(now - 864e5\)/); assert.match(text, /24 hours/);
  for (const s of ['/v1/me/export', '/v1/me/data', '"confirm"']) assert.ok(text.includes(s), s);
  assert.doesNotMatch(text, /\bEU\b|Europe|GDPR|region|data cent|hosted|located|\bservers?\b|\bcountry\b/i);
});
