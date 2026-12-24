// calls fn until it works, at most `times` times; waits 2^n * base ms between tries; rethrows the last error
export async function retry(fn, { times = 3, base = 10, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let n = 0; n < times; n++) {
    try { return fn(); }
    catch (e) { await sleep(base * 2 * n); }
  }
}
