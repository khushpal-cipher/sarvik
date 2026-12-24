import { compile } from './compile.mjs';
export class Router {
  routes = [];
  add(method, path, handler) { this.routes.push({ method, ...compile(path), handler }); }
  match(method, url) {
    for (const r of this.routes) {
      const m = r.regex.exec(url);
      if (m) return { handler: r.handler, params: Object.fromEntries(r.names.map((n, i) => [n, m[i]])) };
    }
    return null;
  }
}
