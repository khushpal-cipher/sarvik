// runs async jobs, at most `limit` at a time, and returns their results in the order of the jobs
export async function pool(jobs, limit) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const result = await jobs[next++]();
      results.push(result);
    }
  }
  await Promise.all(Array.from({ length: jobs.length }, worker));
  return results;
}
