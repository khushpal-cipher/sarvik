export const escape = s => String(s).replace('<', '&lt;').replace('>', '&gt;').replace('&', '&amp;');
