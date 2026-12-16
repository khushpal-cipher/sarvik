// Renders README.md from README.template.md with the name from src/brand.js. The test fails if README.md is stale.
import { readFileSync, writeFileSync } from 'node:fs';
import { NAME, TAGLINE, SLUG } from '../src/brand.js';

export const render = () => readFileSync(new URL('../README.template.md', import.meta.url), 'utf8')
  .replaceAll('{{NAME}}', NAME).replaceAll('{{TAGLINE}}', TAGLINE).replaceAll('{{SLUG}}', SLUG);
if (import.meta.main) writeFileSync(new URL('../README.md', import.meta.url), render());
