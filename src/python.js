import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Python for the chat page (Pyodide), served to the browser and run there, never on the gateway. It is there once
// `node scripts/get-python.mjs` has fetched it; without it the page shows no Run button.
export const PYTHON_DIR = process.env.KIF_PYTHON_DIR || fileURLToPath(new URL('../python-runtime', import.meta.url));
export const PYTHON_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const TYPE = { mjs: 'text/javascript; charset=utf-8', wasm: 'application/wasm', zip: 'application/zip', json: 'application/json' };
export const pythonOn = () => PYTHON_FILES.every(f => existsSync(join(PYTHON_DIR, f)));

// The worker the code runs in. Its policy lets it load these files and nothing else: a program a model wrote cannot
// reach this gateway, the web or the page, whatever it tries.
const WORKER = `import { loadPyodide } from './pyodide.mjs';
const say = (kind, text) => postMessage({ kind, text: String(text) });
onmessage = async ({ data }) => {
  try {
    const py = await loadPyodide(); say('ready', '');
    py.setStdout({ batched: t => say('out', t) }); py.setStderr({ batched: t => say('out', t) });
    const v = await py.runPythonAsync(data);
    say('done', v === undefined || v === null ? '' : v);
  } catch (e) { say('error', e?.message ?? e); }
};
`;
// GET /python/<file> -> { body, headers }, or null when there is no such file
export function pythonFile(name, host) {
  if (!pythonOn() || !/^[\w.:[\]-]+$/.test(host ?? '')) return null;
  if (name === 'worker.mjs') return { body: WORKER, headers: { 'content-type': TYPE.mjs, 'cache-control': 'no-cache',
    'content-security-policy': `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src http://${host}/python/ https://${host}/python/` } };
  if (!PYTHON_FILES.includes(name)) return null;
  return { body: readFileSync(join(PYTHON_DIR, name)), headers: { 'content-type': TYPE[name.split('.').at(-1)], 'cache-control': 'public, max-age=3600' } };
}
