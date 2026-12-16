import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromGit, resolveTags } from '../src/tagging.js';

test('branch feature/KIF-12-x yields ticket KIF-12; commit subject yields PR', () => {
  assert.deepEqual(fromGit({ branch: 'feature/KIF-12-x', subject: 'Fix login (#431)' }),
    { branch: 'feature/KIF-12-x', ticket: 'KIF-12', pr: '431' });
  assert.equal(fromGit({ remote: 'git@github.com:acme/shop.git' }).repo, 'acme/shop');
});

test('outside a repo returns {} and never throws', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-notrepo-'));
  try {
    assert.deepEqual(await resolveTags({ headers: {}, cwd: dir }), {});
    assert.deepEqual(await resolveTags({ headers: {}, cwd: join(dir, 'missing') }), {});
    assert.deepEqual(await resolveTags({}), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reads a real temp git repo; explicit header wins', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-repo-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  try {
    git('init', '-q');
    git('checkout', '-q', '-b', 'feature/KIF-12-x');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'Add refunds (#431)');
    // no GitHub remote, so no network call
    assert.deepEqual(await resolveTags({ headers: {}, cwd: dir }), { branch: 'feature/KIF-12-x', ticket: 'KIF-12', pr: '431' });
    const t = await resolveTags({ headers: { 'x-kif-tags': 'ticket=OPS-7,feature=search' }, cwd: dir });
    assert.equal(t.ticket, 'OPS-7');
    assert.equal(t.feature, 'search');
    assert.equal(t.pr, '431');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
