// The docs site: every page renders in the site layout with its sidebar, links stay inside the docs, the facts it states
// match the code, and the search finds sections and escapes what it echoes.
import { base, close } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAME, HEADER_PREFIX, MODEL_PREFIX } from '../src/brand.js';
import { PAGES, GROUPS, searchDocs } from '../src/docs.js';
import { MAX_UPLOAD_BYTES } from '../src/uploads.js';
import { BUDGET_MAX_TOKENS } from '../src/pipeline.js';

test.after(close);
const get = async p => { const r = await fetch(base + p); return { r, html: await r.text() }; };
const url = p => p.slug ? `/docs/${p.slug}` : '/docs';

test('every docs page: 200, one H1, title and description, sidebar with every page, no placeholder, no external request', async () => {
  for (const p of PAGES) {
    const { r, html } = await get(url(p));
    assert.equal(r.status, 200, url(p));
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.equal(html.match(/<h1[\s>]/g).length, 1, `${url(p)}: one H1`);
    const title = /<title>([^<]*)<\/title>/.exec(html)[1];
    assert.ok(title.includes(NAME) && title.length <= 60, `${url(p)}: title "${title}"`);
    const d = /name="description" content="([^"]*)"/.exec(html)[1].length;
    assert.ok(d >= 150 && d <= 160, `${url(p)}: description is ${d} characters`);
    assert.doesNotMatch(html, /\{\{[\w.]+\}\}/, `${url(p)}: no placeholder left`);
    assert.doesNotMatch(html, /(src|href)=["']?(https?:)?\/\//, `${url(p)}: no external request`);
    for (const q of PAGES) assert.ok(html.includes(`href="${url(q)}"`), `${url(p)}: sidebar links ${url(q)}`);
    assert.equal(html.match(/aria-current="page"/g).length, 2, `${url(p)}: the header's Docs link and this page are marked current`);
    assert.ok(html.includes(`href="${url(p)}" aria-current="page"`));
    assert.match(html, /<form class="docs-search" action="\/docs\/search" method="get"/);
  }
});

test('the sidebar is grouped in order, and every group has a page', async () => {
  const { html } = await get('/docs');
  const groups = [...html.matchAll(/<p class="docs-group">([^<]*)<\/p>/g)].map(m => m[1]);
  assert.deepEqual(groups, GROUPS);
  for (const g of GROUPS) assert.ok(PAGES.some(p => p.group === g), g);
});

test('every link inside the docs points at a page that exists, and every anchor at a heading on it', async () => {
  const ids = new Map(PAGES.map(p => [url(p), new Set([...p.body.matchAll(/<h2 id="([\w-]+)"/g)].map(m => m[1]))]));
  for (const p of PAGES) for (const [, path, anchor] of p.body.matchAll(/href="(\/docs[\w/-]*)(?:#([\w-]+))?"/g)) {
    assert.ok(ids.has(path), `${url(p)} links ${path}`);
    if (anchor) assert.ok(ids.get(path).has(anchor), `${url(p)} links ${path}#${anchor}`);
  }
});

test('an unknown docs page is a 404 in the docs layout', async () => {
  const { r, html } = await get('/docs/no-such-page');
  assert.equal(r.status, 404);
  assert.match(html, /No such page/);
  assert.match(html, /class="docs-nav"/);
});

test('the docs state the code\'s own names and limits', async () => {
  const all = PAGES.map(p => p.body).join('\n');
  for (const h of ['gate', 'stream', 'warning', 'sources', 'sources-used', 'rule', 'cost-usd', 'tags', 'data-version'])
    assert.ok(all.includes(HEADER_PREFIX + h), `mentions ${HEADER_PREFIX}${h}`);
  assert.ok(all.includes(MODEL_PREFIX + 'auto'));
  assert.ok(all.includes(`${MAX_UPLOAD_BYTES.toLocaleString('en-US')} bytes`), 'upload limit');
  assert.ok(all.includes(`max_tokens: ${BUDGET_MAX_TOKENS}`), 'budget default max_tokens');
  // the task map shown is the one shipped
  const policy = JSON.parse(readFileSync(new URL('../task-policy.json', import.meta.url)));
  for (const [t, m] of Object.entries(policy.tasks)) assert.ok(all.includes(`&#34;${t}&#34;: &#34;${m}&#34;`), `task ${t}`);
  // every server header name the docs list in the reference is one the server sets
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const ref = PAGES.find(p => p.slug === 'headers').body;
  for (const [, n] of ref.matchAll(new RegExp(`<code>${HEADER_PREFIX}([a-z-]+)</code>`, 'g')))
    assert.ok(server.includes(`'x-kif-${n}'`), `x-kif-${n} is set by the server`);
});

test('search: finds the section, ranks the page title first, needs every word, and links an anchor', () => {
  const hits = searchDocs('tool trail');
  assert.equal(hits[0].url, '/docs/tools#trail');
  assert.equal(hits[0].section, 'The tool trail in the ledger');
  assert.ok(searchDocs('Idempotency-Key').some(h => h.url === '/docs/keys#idempotency'));
  assert.ok(searchDocs('quota_exceeded').length >= 2);
  assert.deepEqual(searchDocs('tool zzzznotaword'), []);
  assert.deepEqual(searchDocs('   '), []);
  for (const h of searchDocs('budget')) assert.match(h.url, /^\/docs(\/[\w-]+)?(#[\w-]+)?$/);
});

test('search page: results with highlighted words, and the query escaped wherever it is echoed', async () => {
  const { r, html } = await get('/docs/search?q=' + encodeURIComponent('raw stream'));
  assert.equal(r.status, 200);
  assert.match(html, /<ol class="docs-results">/);
  assert.match(html, /href="\/docs\/streaming#raw"/);
  assert.match(html, /<mark>raw<\/mark>/i);
  assert.match(html, /value="raw stream"/);
  const x = await get('/docs/search?q=' + encodeURIComponent('<script>alert(1)</script> "x'));
  assert.doesNotMatch(x.html, /<script>alert/);
  assert.match(x.html, /&#60;script&#62;alert\(1\)/);
  assert.match(x.html, /No section has every one of those words/);
  const empty = await get('/docs/search');
  assert.equal(empty.r.status, 200);
  assert.match(empty.html, /Type a word or two/);
});
