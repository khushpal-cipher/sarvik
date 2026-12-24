import { DatabaseSync } from 'node:sqlite';
import { NAME, SLUG } from './brand.js';

const SAVED = 'case when r.correct_checked then r.baseline_usd - r.actual_usd else 0 end';
const UNIT = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 };
// "1h" -> ms epoch of one hour ago; null when the text is not <number><s|m|h|d>.
export const sinceMs = s => { const m = /^(\d+)([smhd])$/.exec(s ?? ''); return m ? Date.now() - m[1] * UNIT[m[2]] : null; };

// Cost per result: one query behind kif.cost_by_tag, the terminal view, the dashboard and the MCP tool.
// team: only that team's rows; tag: only requests carrying "k=v"; tags: only these "k=v" groups.
export function costByTag(db, { since = 0, tag, team, tags } = {}) {
  const w = ['r.ts >= :since', "j.key in ('pr','ticket','feature','task')"], p = { since };
  if (team !== undefined) { w.push('r.team is :team'); p.team = team; }
  if (tag) {
    const i = tag.indexOf('=');
    w.push('exists (select 1 from json_each(r.tags) t where t.key = :tk and t.value = :tv)');
    Object.assign(p, { tk: tag.slice(0, i), tv: tag.slice(i + 1) });
  }
  if (tags) { w.push("j.key || '=' || j.value in (select value from json_each(:only))"); p.only = JSON.stringify(tags); }
  return db.prepare(`select j.key || '=' || j.value tag, count(*) requests, round(sum(r.actual_usd), 8) cost_usd,
    round(sum(${SAVED}), 8) saved_usd, round(sum(case when r.correct_checked then 0 else r.actual_usd end), 8) unchecked_usd from requests r, json_each(r.tags) j where ${w.join(' and ')}
    group by tag order by cost_usd desc, tag limit 200`).all(p);
}

// Read-only summary of the ledger. since: ms epoch; tag: "key=value".
export function report(path, { since = 0, tag } = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!db.prepare('pragma table_info(requests)').all().some(c => c.name === 'form_ok')) throw new Error('this ledger was made by an older version: start the gateway once and it is brought up to date');
    const where = ['r.ts >= :since'], p = { since };
    if (tag) {
      const i = tag.indexOf('=');
      where.push('exists (select 1 from json_each(r.tags) j where j.key = :tk and j.value = :tv)');
      Object.assign(p, { tk: tag.slice(0, i), tv: tag.slice(i + 1) });
    }
    const W = `from requests r where ${where.join(' and ')}`;
    const t = db.prepare(`select count(*) n, coalesce(sum(r.actual_usd),0) paid, coalesce(sum(${SAVED}),0) saved,
      coalesce(sum(case when r.correct_checked then r.baseline_usd else 0 end),0) vbase, coalesce(sum(r.cache_hit),0) hits,
      coalesce(sum(case when r.escalations > 0 then 1 else 0 end),0) esc, coalesce(sum(1 - r.cache_hit),0) live,
      coalesce(sum(r.gate_failed),0) gate_failures, coalesce(sum(r.baseline_usd),0) list, group_concat(distinct r.baseline_model) baselines,
      coalesce(sum(r.correct_checked is not 1),0) unchecked, coalesce(sum(case when r.correct_checked then 0 else r.actual_usd end),0) unchecked_usd,
      coalesce(sum(case when r.form_ok=0 then r.actual_usd else 0 end),0) failed_usd, coalesce(sum(r.form_ok=0),0) failed ${W}`).get(p);
    const pct = (a, b) => b ? +(100 * a / b).toFixed(1) : 0;
    return {
      requests: t.n, list_usd: t.list, baseline_models: t.baselines?.split(',') ?? [],
      unchecked: t.unchecked, unchecked_spend_pct: pct(t.unchecked_usd, t.paid), failed: t.failed, failed_spend_pct: pct(t.failed_usd, t.paid), saved_usd: t.saved, saved_pct: pct(t.saved, t.vbase), paid_usd: t.paid,
      cache_hit_pct: pct(t.hits, t.n), escalation_pct: pct(t.esc, t.live), gate_failures: t.gate_failures,
      models: db.prepare(`select r.served_model model, count(*) n, sum(r.actual_usd) cost ${W} and r.served_model is not null
        group by r.served_model order by n desc`).all(p).map(m => ({ ...m, share_pct: pct(m.n, t.n) })),
      tags: costByTag(db, { since, tag }),
      recent: db.prepare(`select r.ts, r.served_model model, r.route_reason reason, r.actual_usd cost, r.cache_hit
        ${W} order by r.id desc limit 12`).all(p),
    };
  } finally { db.close(); }
}

const usd = x => '$' + (x ?? 0).toFixed(x >= 1 ? 2 : 6);

export function render(d, { color = false, oneline = false } = {}) {
  const c = (code, s) => color ? `\x1b[${code}m${s}\x1b[0m` : s, b = s => c(1, s), dim = s => c(2, s);
  // no saving percent here: it would cover only the answers a real check called correct, and that is a small part
  const list = `the same answers at ${d.baseline_models.join(', ') || 'baseline'} list price ${usd(d.list_usd)}`;
  const unchecked = `failed or unchecked ${d.failed} of ${d.requests}, ${d.failed_spend_pct}% of spend · not checked for correctness ${d.unchecked} of ${d.requests}, ${d.unchecked_spend_pct}%`;
  const line = `${SLUG}: ${d.requests} req · paid ${usd(d.paid_usd)} · ${list} · ${unchecked} · quality not compared` +
    ` · cache ${d.cache_hit_pct}% · escalation ${d.escalation_pct}%`;
  if (oneline) return line;
  const out = [b(`${NAME} · what was paid, and what was checked`),
    `requests ${d.requests}   paid ${usd(d.paid_usd)}   ${list}`,
    `${unchecked}   quality not compared`,
    `cache hit ${d.cache_hit_pct}%   escalation ${d.escalation_pct}%   gate failures ${d.gate_failures}`, '', b('Model mix')];
  for (const m of d.models) out.push(`  ${m.model.padEnd(16)} ${String(m.share_pct).padStart(5)}%  ${String(m.n).padStart(5)} req  ${usd(m.cost)}`);
  out.push('', b('Cost per tag'));
  if (!d.tags.length) out.push(dim('  no pr/ticket/feature/task tags yet (send x-kif-tags or x-kif-cwd)'));
  for (const t of d.tags) out.push(`  ${t.tag.padEnd(24)} ${String(t.requests).padStart(5)} req  cost ${usd(t.cost_usd)}  unchecked ${usd(t.unchecked_usd)}  saved on answers checked correct ${usd(t.saved_usd)}`);
  out.push('', b('Last 12 requests'));
  for (const r of d.recent) out.push(`  ${new Date(r.ts).toISOString().slice(11, 19)}  ${(r.cache_hit ? 'cache' : r.model ?? 'failed').padEnd(14)} ` +
    `${usd(r.cost).padStart(10)}  ${dim((r.reason ?? '').slice(0, 90))}`);
  return out.join('\n');
}
