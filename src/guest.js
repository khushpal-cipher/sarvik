import { db, temporary } from './db.js';
import { issueKey, locked } from './orgs.js';

// Guests: someone who wants to try the chat gets a key of their own that keeps nothing, may only chat, ends after a day
// and stops at a few cents. Off until whoever runs the gateway says what all guests together may cost in a month
// (KIF_GUEST_USD). A guest's team name starts with "~", which no organisation made by an admin can have.
export const GUESTS = '~guests';
const EACH_USD = 0.05, HOURS = 24, A_MINUTE = 10; // new guests a minute, over everyone: the address behind a proxy proves nothing
const limit = () => { const n = Number(process.env.KIF_GUEST_USD); return Number.isFinite(n) && n > 0 && !temporary ? n : 0; };
export const guestOn = () => limit() > 0;
export const isGuest = a => a.team === GUESTS;

export function newGuest() {
  const total = limit(), now = Date.now(), expires = now + HOURS * 3_600_000, cap = Math.min(EACH_USD, total);
  if (!total) throw Object.assign(new Error('guests are not let in on this gateway: ask whoever runs it for a key'), { status: 404, code: 'not_found' });
  return locked(() => {
    if (db.prepare('select count(*) n from keys where team=? and created>?').get(GUESTS, now - 60_000).n >= A_MINUTE)
      throw Object.assign(new Error('many guests are starting right now: try again in a minute'), { status: 429, code: 'rate_limited' });
    db.prepare('insert into orgs (team, monthly_cap_usd, created) values (?,?,?) on conflict(team) do update set monthly_cap_usd=excluded.monthly_cap_usd').run(GUESTS, total, now);
    const { key } = issueKey({ team: GUESTS, cap, expires, scopes: ['chat'], noStore: true });
    return { key, expires_at: new Date(expires).toISOString(), limit_usd: cap };
  });
}
