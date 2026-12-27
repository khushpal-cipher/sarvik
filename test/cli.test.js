// The installer and the agent instructions the gateway hands out (src/cli.js). The tool itself is tested in cli/tests.
import { base, close } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installer, agentSetup, wheel } from '../src/cli.js';
import { SLUG } from '../src/brand.js';
test.after(close);

test('a strange host name never reaches the script or the instructions', () => {
  for (const f of [installer, agentSetup]) {
    for (const bad of ["x';rm -rf ~;'", 'a b', '$(id)', 'x\ny']) assert.ok(!f(bad).includes(bad), bad);
    if (f === agentSetup) assert.match(f('gw.example.com'), /https:\/\/gw\.example\.com\/install\.sh/);
  }
});

test('the agent is told to ask first and to stay away from the key', async () => {
  const t = await (await fetch(base + '/agent-setup')).text();
  assert.ok(t.includes(base), 'it names the gateway it was read from');
  assert.match(t, /Only after a clear yes/); assert.match(t, new RegExp(`never run "${SLUG} key"`));
});

test('the installer installs the package only when its checksum fits', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-')); t.after(() => rmSync(dir, { recursive: true }));
  const dist = new URL('../cli/dist/', import.meta.url).pathname, had = wheel();
  if (!had) { // a stand-in package, so this runs without uv; a real build is left alone
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))), f = join(dist, `${SLUG}-${version}-py3-none-any.whl`);
    mkdirSync(dist, { recursive: true }); writeFileSync(f, 'package'); t.after(() => rmSync(f));
  }
  mkdirSync(join(dir, 'bin')); writeFileSync(join(dir, 'bin/uv'), `#!/bin/sh\necho "$@" > ${dir}/ran\ncp "$4" ${dir}/got\n`); chmodSync(join(dir, 'bin/uv'), 0o755);
  const script = await (await fetch(base + '/install.sh')).text(), env = { PATH: `${dir}/bin:/usr/bin:/bin` };
  const run = s => new Promise(r => { const p = spawn('/bin/sh', [], { env }); let err = ''; p.stderr.on('data', d => err += d); p.on('close', code => r({ code, err })); p.stdin.end(s); });
  const bad = await run(script.replace(/'[0-9a-f]{64}'/, `'${'0'.repeat(64)}'`));
  assert.equal(bad.code, 1); assert.match(bad.err, /does not match its checksum/); assert.ok(!existsSync(join(dir, 'ran')));
  const ok = await run(script);
  assert.equal(ok.code, 0, ok.err); assert.match(readFileSync(join(dir, 'ran'), 'utf8'), /^tool install --force /);
  assert.deepEqual(readFileSync(join(dir, 'got')), wheel().body);
});
