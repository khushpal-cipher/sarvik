// The product name lives in src/brand.js only. Everything else reads it; this test fails on a second hard-coded copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { NAME, TAGLINE, SLUG } from '../src/brand.js';
import { render } from '../scripts/readme.mjs';
import { handle } from '../src/mcp.js';
import { render as renderStatus } from '../src/status.js';

const root = new URL('..', import.meta.url).pathname;
// brand.js is the one place. README.md is generated from its template (checked below). PLAN.md is the dated v1 design
// record that discusses the name itself (meaning, trademark check), not a product surface.
// package.json cannot import the constant; the last test checks its name matches.
// cli/pyproject.toml is the same case as package.json: cli/tests checks its name.
const ALLOWED = new Set(['src/brand.js', 'README.md', 'PLAN.md', 'package.json', 'cli/pyproject.toml']);
const SKIP_DIR = new Set(['node_modules', '.git', 'bench', 'secrets']); // secrets/ holds git-ignored credential files, not product text
const TEXT = /\.(js|mjs|json|md|html|css|txt|py|toml)$|^\.gitignore$/;

function* files(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (!SKIP_DIR.has(f)) yield* files(p); }
    else if (TEXT.test(f)) yield relative(root, p);
  }
}

test('no second hard-coded copy of the product name', () => {
  const re = new RegExp(NAME, 'i');
  const copies = [...files(root)].filter(f => !ALLOWED.has(f) && re.test(readFileSync(join(root, f), 'utf8')));
  assert.deepEqual(copies, [], `the name is hard-coded in: ${copies.join(', ')}; read it from src/brand.js`);
});

test('README.md is rendered from the template with the current name', () => {
  assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), render(), 'stale README.md: run npm run readme');
  assert.ok(render().startsWith(`# ${NAME} — ${TAGLINE}`));
});

test('the surfaces read the constant: MCP server, terminal view, pages, response metadata', async () => {
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, SLUG);
  assert.equal(init.result.serverInfo.title, NAME);
  const d = { requests: 0, saved_pct: 0, saved_usd: 0, paid_usd: 0, list_usd: 0, baseline_models: [], unchecked: 0, unchecked_spend_pct: 0, cache_hit_pct: 0, escalation_pct: 0, top: [], tags: [], models: [] };
  assert.ok(renderStatus(d, { oneline: true }).startsWith(SLUG + ':'));
  for (const f of ['home.html', 'models.html', 'setup.html', 'benchmark.html', 'privacy.html', 'dashboard.html', 'chat.html']) {
    const html = readFileSync(join(root, 'public', f), 'utf8');
    assert.match(html, /<h1[^>]*>\{\{NAME\}\}/, `${f}: the H1 takes the name from the server`);
    assert.match(html, /<title>[^<]*\{\{NAME\}\}/, `${f}: the title takes the name from the server`);
  }
  assert.match(readFileSync(join(root, 'public/partials/header.html'), 'utf8'), /class="wordmark"[^>]*>\{\{NAME\}\}</);
  assert.match(readFileSync(join(root, 'src/pipeline.js'), 'utf8'), /gateway: NAME/);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, SLUG, 'package.json name follows src/brand.js');
  assert.ok(pkg.description.startsWith(NAME + ','), 'package.json description names the product');
});
