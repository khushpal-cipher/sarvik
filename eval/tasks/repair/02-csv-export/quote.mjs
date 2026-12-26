export function quote(value) {
  const s = String(value);
  return s.includes(',') ? '"' + s + '"' : s;
}
