import { readFileSync } from 'node:fs';
import { MODEL_PREFIX as P, OLD_MODEL_PREFIXES } from './brand.js';

export const POLICY = JSON.parse(readFileSync(new URL('../task-policy.json', import.meta.url)));
// An old-prefix id becomes the canonical one; anything else is returned as given.
export const canonModel = m => { const old = typeof m === 'string' && OLD_MODEL_PREFIXES.find(p => m.startsWith(p)); return old ? P + m.slice(old.length) : m; };
// The bare model id: either prefix, or none (task-policy.json uses bare ids).
export const bareModel = m => { m = canonModel(m); return m.startsWith(P) ? m.slice(P.length) : m; };
const id = bareModel;

// Which rule picks the first model. Precedence: x-kif-model header > model "<slug>/<id>" > task map > default.
// pick 'auto' hands the request to the router.
export function decide({ model = '', header, task, type, policy = POLICY }) {
  model = canonModel(model);
  if (header) return { pick: id(header), rule: `override:header->${id(header)}` };
  if (model.startsWith(P) && model !== P + 'auto' && !model.startsWith(P + 'task:'))
    return { pick: id(model), rule: `override:model->${id(model)}` };
  const [t, src] = task ? [task, 'header'] : model.startsWith(P + 'task:') ? [model.slice(P.length + 5), 'model'] : [type, 'inferred'];
  const mapped = policy.tasks?.[t];
  const [name, target] = mapped && id(mapped) !== 'auto' ? [t, mapped] : ['default', policy.default];
  return { pick: id(target), rule: `policy:${name}->${id(target)} (task=${t}, ${src})` };
}

// The chosen model, then one model per higher tier, never the same model twice. byTier: models sorted by tier.
export function ladder(byTier, first, max = POLICY.max_rungs) {
  const out = [first];
  for (const m of byTier) if (m.tier > out.at(-1).tier && !out.includes(m)) out.push(m);
  // the keyless tier is the last resort: tried once every keyed or local rung has failed, whatever its tier
  const keyless = byTier.filter(m => m.providers?.every(p => p.kind === 'keyless') && !out.includes(m));
  return [...out.slice(0, max), ...keyless];
}
