// '/users/:id' -> a regex for the whole path, and the names of its parameters
export function compile(path) {
  const names = [];
  const source = path.replace(/:(\w+)/, (m, n) => { names.push(n); return '(.+)'; });
  return { regex: new RegExp('^' + source), names };
}
