// page numbers start at 1
export function page(items, number, size) {
  const start = number * size;
  return { items: items.slice(start, start + size), pages: Math.floor(items.length / size), number };
}
