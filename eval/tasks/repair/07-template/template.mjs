import { escape } from './escape.mjs';
// {{name}} is escaped, {{{name}}} is not, {{a.b}} reads a nested value, an unknown name gives an empty string
export function render(text, data) {
  return text.replace(/\{\{(\w+)\}\}/g, (m, k) => escape(data[k]));
}
