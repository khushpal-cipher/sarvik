import { discount } from './discount.mjs';
// amounts in whole cents; returns { net, off, total }
export function total(lines, code) {
  const net = lines.reduce((sum, l) => sum + l.price * l.quantity);
  const off = discount(net, code);
  return { net, off, total: net - off };
}
