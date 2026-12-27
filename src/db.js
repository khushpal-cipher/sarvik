import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './brand.js';

const file = process.env.KIF_DB || DB_FILE;
export const db = new DatabaseSync(file);
// A serverless host wipes /tmp between starts: what is recorded there does not last, so no monthly limit can rest on it.
export const temporary = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) && /^(\/private)?\/tmp\//.test(file);
// Another process holding the write lock (a budget hold, a ledger write) is waited for, not an error.
db.exec('pragma busy_timeout = 5000');
// Deleted rows are overwritten in the file, so an expired answer is gone, not only unlisted.
db.exec('pragma secure_delete = on');
db.exec(`
create table if not exists keys (hash text primary key, team text not null, created integer not null);
create table if not exists requests (
  id integer primary key autoincrement, ts integer not null, team text, key_id text,
  tags text not null default '{}', requested_model text, baseline_model text,
  tier_path text, served_model text, gates text, tokens_in integer, tokens_out integer,
  actual_usd real, cash_usd real, baseline_usd real, saved_usd real,
  cache_hit integer, form_ok integer, correct_checked integer, escalations integer, gate_failed integer,
  latency_ms integer, upstream_ms integer, features text, route_reason text
);

-- People under a team, each with an optional monthly limit across all of their keys.
create table if not exists people (id text primary key, team text not null, person text not null, monthly_cap_usd real, created integer not null);
-- Ingested documents, one row per version; a superseded version keeps its row but not its text.
create table if not exists documents (id integer primary key autoincrement, source text not null, ext_id text not null,
  version text not null, hash text not null, title text, content text, embed text, ingested integer not null,
  superseded integer, superseded_reason text);
create index if not exists documents_current on documents (source, ext_id) where superseded is null;
-- Budget holds: the most an in-flight request could cost, counted against its person until it is settled.
create table if not exists reservations (id integer primary key autoincrement, person_id text not null, amount_usd real not null, created integer not null);
-- Stored answers. The question is kept as hashes only: of its text, for an exact match, and of the numbers in it. The
-- vector is kept only while matching by meaning is on. The two older tables held the question itself: dropped.
drop table if exists cache; drop table if exists sem_cache;
create table if not exists answers (id integer primary key autoincrement, key text not null, team text,
  question text not null, numbers text not null, embed text not null, embedder text not null, response text not null, correct integer,
  data_version text, created integer not null, hits integer not null default 0);
create index if not exists answers_key on answers(key, created);
create table if not exists idempotency (team text, key text, hash text not null, result text, created integer not null,
  primary key (team, key));
-- Marks people gave an answer (good 1 or 0): one per request and key, no text. scripts/train-router.mjs reads them.
create table if not exists feedback (request integer not null, key_id text not null, good integer not null, created integer not null,
  primary key (request, key_id));
-- How a job ended (the tag job=<name>), said by whoever ran it: what a finished job costs rests on it.
create table if not exists jobs (team text not null, job text not null, status text not null, key_id text, created integer not null,
  primary key (team, job));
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
// Up to phase 4 this column was called verified, but it only ever said that the form of the answer was fine.
if (db.prepare('pragma table_info(requests)').all().some(x => x.name === 'verified')) try { db.exec('alter table requests rename column verified to form_ok'); } catch (e) { if (!/no such column/.test(e.message)) throw e; }
// Columns added after v1: added in place so an existing ledger file needs no migration step.
const has = (t, c) => db.prepare(`pragma table_info(${t})`).all().some(x => x.name === c);
// key_id(s): the key that stored it, so one person's data can be found (erase.js). process: who is working on it (limits.js).
for (const [t, c, type] of [['chats', 'key_ids', 'text'], ['sources', 'key_id', 'text'], ['answers', 'key_id', 'text'], ['idempotency', 'key_id', 'text'], ['idempotency', 'process', 'text'], ['chats', 'summary', 'text'], ['chats', 'project', 'text'], ['requests', 'correct_checked', 'integer'], ['answers', 'correct', 'integer'], ['requests', 'correlation_id', 'text'], ['requests', 'attempts', 'text'],
  ['keys', 'monthly_cap_usd', 'real'], ['keys', 'expires_at', 'integer'],
  ['keys', 'person_id', 'text'], ['keys', 'prefix', 'text'], ['keys', 'revoked', 'integer'], ['people', 'removed', 'integer'], ['requests', 'person_id', 'text'], ['requests', 'sources', 'text'], ['keys', 'scopes', 'text'], ['keys', 'min_tier', 'integer'], ['keys', 'no_store', 'integer'], ['keys', 'cache', 'text'], ['reservations', 'key_id', 'text'], ['reservations', 'team', 'text'], ['documents', 'embedder', 'text'], ['requests', 'endpoint', 'text'], ['requests', 'tool_trail', 'text'], ['requests', 'compression', 'text'], ['requests', 'tokens_est', 'integer'], ['requests', 'session_id', 'text'], ['feedback', 'versus', 'integer']]) {
  // two processes opening a new file together can both see the column missing; the second add is harmless
  if (!has(t, c)) try { db.exec(`alter table ${t} add column ${c} ${type}`); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
}
// A limit is checked before every call by adding up this month's rows of one key, person or organisation.
for (const c of ['key_id', 'person_id', 'team']) db.exec(`create index if not exists requests_${c}_ts on requests (${c}, ts)`);
