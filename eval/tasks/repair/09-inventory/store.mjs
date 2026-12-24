export function createStore() {
  const stock = {};
  return {
    add(sku, n) { stock[sku] = n; },
    remove(sku, n) {
      stock[sku] -= n;
      if (stock[sku] < 0) throw new Error('not enough ' + sku);
    },
    count: sku => stock[sku],
    list: () => stock,
  };
}
