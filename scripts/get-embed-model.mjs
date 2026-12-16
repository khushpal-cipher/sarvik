import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { EMBED_DIR } from '../src/embed.js';

// Downloads the free local embedding model used for retrieval: Model2Vec potion-base-8M (MIT licence,
// minishlab on Hugging Face, no account, no key), pinned to one revision. About 31 MB.
const REPO = 'minishlab/potion-base-8M', REV = 'bf8b056651a2c21b8d2565580b8569da283cab23';
const FILES = ['config.json', 'tokenizer.json', 'model.safetensors'];
mkdirSync(EMBED_DIR, { recursive: true });
for (const f of FILES) {
  const to = join(EMBED_DIR, f);
  if (!existsSync(to)) {
    const url = `https://huggingface.co/${REPO}/resolve/${REV}/${f}`;
    const res = await fetch(url);
    if (!res.ok) { console.error(`${f}: ${url} answered ${res.status}`); process.exit(1); }
    writeFileSync(to, Buffer.from(await res.arrayBuffer()));
  }
  const b = readFileSync(to);
  console.log(`${f}  ${b.length} bytes  sha256 ${createHash('sha256').update(b).digest('hex')}`);
}
console.log(`from https://huggingface.co/${REPO} at revision ${REV}, into ${EMBED_DIR}`);
