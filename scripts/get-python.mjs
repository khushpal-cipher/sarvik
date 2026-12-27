import { mkdirSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { PYTHON_DIR, PYTHON_FILES } from '../src/python.js';

// Downloads Python for the browser (Pyodide, MPL-2.0), so the chat page can run Python on the computer of the person
// reading it. One version, checked against its published checksum. About 14 MB on disk, no account.
const VERSION = '314.0.8', URL_ = `https://registry.npmjs.org/pyodide/-/pyodide-${VERSION}.tgz`;
const SHA512 = '74Wq1kXOC+CCEzAfxuRAO701nAcCMLjf8NrwvWpu8S41dVMXwXmLQ05dYB+F4e46AdnGo0oq7YHSVUpHsoarLQ==';
const res = await fetch(URL_);
if (!res.ok) { console.error(`${URL_} answered ${res.status}`); process.exit(1); }
const body = Buffer.from(await res.arrayBuffer());
if (createHash('sha512').update(body).digest('base64') !== SHA512) { console.error('the download does not match its checksum; nothing was installed'); process.exit(1); }
const next = PYTHON_DIR + '.new', tgz = join(next, 'p.tgz'); // unpacked beside its place, never in a folder of the system
rmSync(next, { recursive: true, force: true }); mkdirSync(next, { recursive: true });
try {
  writeFileSync(tgz, body);
  execFileSync('tar', ['-xzf', tgz, '-C', next, '--strip-components=1', ...PYTHON_FILES.map(f => 'package/' + f)]);
  rmSync(tgz); rmSync(PYTHON_DIR, { recursive: true, force: true }); renameSync(next, PYTHON_DIR); // whole or not at all
} finally { rmSync(next, { recursive: true, force: true }); }
console.log(`Pyodide ${VERSION} is in ${PYTHON_DIR}. Restart the gateway, then reload the chat page.`);
