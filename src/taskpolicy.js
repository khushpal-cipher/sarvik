import { readFileSync } from 'node:fs';
import { MODEL_PREFIX as P, OLD_MODEL_PREFIXES } from './brand.js';
import { config, forTeam } from './upstream.js';

export const POLICY = JSON.parse(readFileSync(new URL('../task-policy.json', import.meta.url)));
// An old-prefix id becomes the canonical one; anything else is returned as given.
export const canonModel = m => { const old = typeof m === 'string' && OLD_MODEL_PREFIXES.find(p => m.startsWith(p)); return old ? P + m.slice(old.length) : m; };
// The bare model id: either prefix, or none (task-policy.json uses bare ids).
// A model that was renamed (was in models.json) still answers to its old id.
const RENAMED = new Map(config().models.flatMap(m => (m.was ?? []).map(old => [old, m.id])));
export const bareModel = m => { m = canonModel(m); m = m.startsWith(P) ? m.slice(P.length) : m; return RENAMED.get(m) ?? m; };
const id = bareModel;

// Which rule picks the first model. Precedence: x-kif-model header > model "<slug>/<id>" > task map > default.
// pick 'auto' hands the request to the router. { unknown } = nobody serves that name: the caller refuses it.
// A Claude name (baselines in models.json) stands for auto and comes back as `substituted`, so the reply can say so.
// inferred: nobody named a model or a task, so with prefer_measured the scores in router-weights.json may choose instead.
export function decide({ model = '', header, task, type, policy = POLICY, team }) {
  const served = name => config().models.some(m => m.id === name && forTeam(m, team));
  model = canonModel(model);
  const legacy = process.env.KIF_UNKNOWN_MODEL === 'auto'; // any name is answered by auto, for clients that cannot change theirs
  if (header) return id(header) === 'auto' || served(id(header)) ? { pick: id(header), rule: `override:header->${id(header)}` } : { unknown: id(header) };
  const name = id(model);
  let substituted;
  if (name && name !== 'auto' && !model.startsWith(P + 'task:')) {
    // a Claude name without the prefix comes from a client that was pointed here, so it stays with Auto even when that model is live
    if (served(name) && (model.startsWith(P) || !config().baselines[name])) return { pick: name, rule: `override:model->${name}` };
    if (model.startsWith(P) || !(config().baselines[name] || legacy)) return { unknown: name };
    substituted = name;
  }
  const [t, src] = task ? [task, 'header'] : model.startsWith(P + 'task:') ? [model.slice(P.length + 5), 'model'] : [type, 'inferred'];
  const mapped = policy.tasks?.[t];
  const [mapTo, target] = mapped && id(mapped) !== 'auto' ? [t, mapped] : ['default', policy.default];
  return { pick: id(target), ...(src === 'inferred' && { inferred: true }), rule: `policy:${mapTo}->${id(target)} (task=${t}, ${src})`, ...(substituted && { substituted }) };
}

// The chosen model, then one model per higher tier, never the same model twice. byTier: models sorted by tier.
// then: models to try right after the first, before the tiers above.
export function ladder(byTier, first, max = POLICY.max_rungs, then = []) {
  const out = [first, ...then];
  for (const m of byTier) if (m.tier > Math.max(first.tier, out.at(-1).tier) && !out.includes(m)) out.push(m);
  // the keyless tier is the last resort: tried once every keyed or local rung has failed, whatever its tier
  const keyless = byTier.filter(m => m.providers?.every(p => p.kind === 'keyless') && !out.includes(m));
  return [...out.slice(0, max), ...keyless];
}
