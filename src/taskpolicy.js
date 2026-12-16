import { readFileSync } from 'node:fs';

export const POLICY = JSON.parse(readFileSync(new URL('../task-policy.json', import.meta.url)));
const id = m => m.replace(/^kif\//, '');

// Which rule picks the first model. Precedence: x-kif-model header > model "kif/<id>" > task map > default.
// pick 'auto' hands the request to the router.
export function decide({ model = '', header, task, type, policy = POLICY }) {
  if (header) return { pick: id(header), rule: `override:header->${id(header)}` };
  if (model.startsWith('kif/') && model !== 'kif/auto' && !model.startsWith('kif/task:'))
    return { pick: id(model), rule: `override:model->${id(model)}` };
  const [t, src] = task ? [task, 'header'] : model.startsWith('kif/task:') ? [model.slice(9), 'model'] : [type, 'inferred'];
  const mapped = policy.tasks?.[t];
  const [name, target] = mapped && mapped !== 'kif/auto' ? [t, mapped] : ['default', policy.default];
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
