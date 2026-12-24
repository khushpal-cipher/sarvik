import { execFile } from 'node:child_process';

// Runs a model's JavaScript against tests, away from this process: a child with no environment, Node's permission model
// on (no files, no child processes, no workers), 64 MB, and inside it a bare context with no require, no process, no
// network and no eval. tests: expressions that must be true. J is JSON.stringify.
// shortcut: Node 24's permission model does not cover the network, so that rests on the bare context alone; add --allow-net rules when the project moves to Node 25
const CHILD = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const{code,tests}=JSON.parse(s),vm=require('node:vm');
const c=vm.createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}}),run=x=>vm.runInContext(x,c,{timeout:1500});
let out;try{run('const J=JSON.stringify;');run(code);out=tests.map(t=>{try{return run('('+t+')')===true}catch{return false}})}catch{out=null}
process.stdout.write(JSON.stringify(out))})`;

// -> { ok, passed, of }; code that does not run passes nothing
export function runTests(code, tests) {
  return new Promise(resolve => {
    const p = execFile(process.execPath, ['--permission', '--max-old-space-size=64', '-e', CHILD], { env: {}, timeout: Math.min(1500 * (tests.length + 1) + 3000, 20_000), maxBuffer: 1e5 }, (e, stdout) => {
      let r = null;
      try { r = JSON.parse(stdout); } catch {}
      const passed = r?.filter(Boolean).length ?? 0;
      resolve({ ok: passed === tests.length, passed, of: tests.length });
    });
    p.stdin.on('error', () => {}); // the child may be gone before it has read everything
    p.stdin.end(JSON.stringify({ code, tests }));
  });
}
export const codeIn = text => (/```(?:js|javascript|mjs)?\s*\n([\s\S]*?)```/i.exec(text)?.[1] ?? text).replace(/^\s*export\s+(default\s+)?/gm, '');
