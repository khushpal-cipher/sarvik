const CODES = { TEN: { percent: 10, min: 0 }, BIG: { percent: 25, min: 10000 } };
export function discount(net, code) {
  const c = CODES[code];
  if (net > c.min) return net * c.percent / 100;
  return 0;
}
