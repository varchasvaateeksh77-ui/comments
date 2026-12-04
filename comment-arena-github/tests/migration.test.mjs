import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sqlPath = path.resolve(here, "../supabase/migrations/001_leaderboard.sql");
const sql = readFileSync(sqlPath, "utf8");
const normalized = sql.toLowerCase();

test("migration defines leaderboard_entries table, constraints, index, and trigger", () => {
  assert.match(normalized, /create table if not exists public\.leaderboard_entries/);
  assert.match(normalized, /char_length\(trim\(handle\)\) between 2 and 32/);
  assert.match(normalized, /wins integer not null default 0 check \(wins >= 0\)/);
  assert.match(normalized, /create index if not exists idx_leaderboard_rank/);
  assert.match(normalized, /create trigger trg_leaderboard_updated_at/);
});

test("migration enables RLS with SELECT-only policy for anon and authenticated", () => {
  assert.match(normalized, /alter table public\.leaderboard_entries enable row level security/);
  assert.match(
    normalized,
    /create policy "public read leaderboard"\s+on public\.leaderboard_entries\s+for select\s+to anon, authenticated\s+using \(true\)/
  );
  assert.doesNotMatch(normalized, /for\s+(insert|update|delete|all)\s+to\s+(anon|authenticated|public)/);
});

test("migration adds leaderboard_entries to supabase_realtime publication", () => {
  assert.match(
    normalized,
    /alter publication supabase_realtime add table public\.leaderboard_entries/
  );
});
