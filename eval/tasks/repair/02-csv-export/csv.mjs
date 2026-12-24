import { quote } from './quote.mjs';
export const toCsv = rows => rows.map(r => r.map(quote).join(',')).join('\n');
