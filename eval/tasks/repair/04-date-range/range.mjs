import { addDays } from './days.mjs';
// every day from start to end, both included, as YYYY-MM-DD
export function range(start, end) {
  const out = [];
  for (let d = start; d < end; d = addDays(d, 1)) out.push(d);
  return out;
}
