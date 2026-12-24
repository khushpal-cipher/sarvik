import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './brand.js';

export const db = new DatabaseSync(process.env.KIF_DB || DB_FILE);
// Another process holding the write lock (a budget hold, a ledger write) is waited for, not an error.
db.exec('pragma busy_timeout = 5000');
db.exec(`
create table if not exists keys (hash text primary key, team text not null, created integer not null);
create table if not exists requests (
  id integer primary key autoincrement, ts integer not null, team text, key_id text,
  tags text not null default '{}', requested_model text, baseline_model text,
  tier_path text, served_model text, gates text, tokens_in integer, tokens_out integer,
  actual_usd real, cash_usd real, baseline_usd real, saved_usd real,
  cache_hit integer, verified integer, escalations integer, gate_failed integer,
  latency_ms integer, upstream_ms integer, features text, route_reason text
);
create table if not exists cache (
  key text not null, last_user text not null, response text not null,
  data_version text, created integer not null
);
create index if not exists cache_key on cache(key);
-- People under a team, each with an optional monthly limit across all of their keys.
create table if not exists people (id text primary key, team text not null, person text not null, monthly_cap_usd real, created integer not null);
-- Ingested documents, one row per version; a superseded version keeps its row but not its text.
create table if not exists documents (id integer primary key autoincrement, source text not null, ext_id text not null,
  version text not null, hash text not null, title text, content text, embed text, ingested integer not null,
  superseded integer, superseded_reason text);
create index if not exists documents_current on documents (source, ext_id) where superseded is null;
-- Budget holds: the most an in-flight request could cost, counted against its person until it is settled.
create table if not exists reservations (id integer primary key autoincrement, person_id text not null, amount_usd real not null, created integer not null);
create table if not exists idempotency (team text, key text, hash text not null, result text, created integer not null,
  primary key (team, key));
create table if not exists orgs (team text primary key, monthly_cap_usd real, created integer not null);
create table if not exists chats (id text primary key, team text not null, title text not null, created integer not null,
  updated integer not null, messages text not null, files text not null);
-- Invite links: the token is stored as its hash, like a key.
create table if not exists invites (hash text primary key, team text not null, person text not null, monthly_cap_usd real,
  created integer not null, expires integer not null, used integer, withdrawn integer);
create index if not exists chats_team on chats (team, updated);
-- Which source type owns each ingested source name, and who may read it: the permission check at request time.
create table if not exists sources (name text primary key, type text not null, access text, updated integer not null);
`);
// Columns added after v1: added in place so an existing ledger file needs no migration step.
const has = (t, c) => db.prepare(`pragma table_info(${t})`).all().some(x => x.name === c);
for (const [t, c, type] of [['requests', 'correlation_id', 'text'], ['requests', 'attempts', 'text'],
  ['keys', 'monthly_cap_usd', 'real'], ['keys', 'expires_at', 'integer'],
  ['keys', 'person_id', 'text'], ['keys', 'prefix', 'text'], ['keys', 'revoked', 'integer'], ['people', 'removed', 'integer'], ['requests', 'person_id', 'text'], ['requests', 'sources', 'text'], ['keys', 'scopes', 'text'], ['keys', 'min_tier', 'integer'], ['reservations', 'key_id', 'text'], ['reservations', 'team', 'text'], ['documents', 'embedder', 'text'], ['requests', 'endpoint', 'text'], ['requests', 'tool_trail', 'text'], ['requests', 'compression', 'text'], ['requests', 'tokens_est', 'integer'], ['requests', 'session_id', 'text']]) {
  // two processes opening a new file together can both see the column missing; the second add is harmless
  if (!has(t, c)) try { db.exec(`alter table ${t} add column ${c} ${type}`); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
}
// A limit is checked before every call by adding up this month's rows of one key, person or organisation.
for (const c of ['key_id', 'person_id', 'team']) db.exec(`create index if not exists requests_${c}_ts on requests (${c}, ts)`);
