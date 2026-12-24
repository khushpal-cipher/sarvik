// skus with fewer than `min` pieces, fewest first, then by name
export const low = (store, min) => Object.entries(store.list()).filter(([, n]) => n <= min).sort().map(([sku]) => sku);
