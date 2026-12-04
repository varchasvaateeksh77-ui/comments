import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRealtimeChange,
  fighterColorForRank,
  formatScoreLabel,
  normalizeHandle,
  sortEntries
} from "../src/lib/leaderboard.ts";

test("normalizeHandle enforces @ prefix and rejects invalid whitespace/lengths", () => {
  assert.equal(normalizeHandle("Comment_3"), "@Comment_3");
  assert.equal(normalizeHandle("  @Comment_3  "), "@Comment_3");
  assert.equal(normalizeHandle(""), "");
  assert.equal(normalizeHandle("@"), "");
  assert.equal(normalizeHandle("@bad handle"), "");
  assert.equal(normalizeHandle(`@${"a".repeat(32)}`), "");
});

test("sortEntries ranks by wins desc, updated_at desc, then handle asc", () => {
  const sorted = sortEntries([
    {
      id: "2",
      handle: "@Bravo",
      wins: 1,
      last_episode: 1,
      updated_at: "2026-12-03T10:00:00Z",
      created_at: "2026-12-03T10:00:00Z"
    },
    {
      id: "1",
      handle: "@Alpha",
      wins: 1,
      last_episode: 2,
      updated_at: "2026-12-03T11:00:00Z",
      created_at: "2026-12-03T10:00:00Z"
    },
    {
      id: "3",
      handle: "@Champ",
      wins: 3,
      last_episode: 3,
      updated_at: "2026-12-03T09:00:00Z",
      created_at: "2026-12-03T09:00:00Z"
    }
  ]);

  assert.deepEqual(
    sorted.map((item) => item.handle),
    ["@Champ", "@Alpha", "@Bravo"]
  );
});

test("applyRealtimeChange handles INSERT, UPDATE, and DELETE", () => {
  const base = [
    {
      id: "id-1",
      handle: "@Comment_1",
      wins: 1,
      last_episode: 1,
      updated_at: "2026-12-03T10:00:00Z",
      created_at: "2026-12-03T10:00:00Z"
    }
  ];

  const afterInsert = applyRealtimeChange(base, {
    eventType: "INSERT",
    new: {
      id: "id-2",
      handle: "@Comment_3",
      wins: 2,
      last_episode: 2,
      updated_at: "2026-12-03T11:00:00Z",
      created_at: "2026-12-03T11:00:00Z"
    }
  });
  assert.deepEqual(
    afterInsert.map((item) => item.handle),
    ["@Comment_3", "@Comment_1"]
  );

  const afterUpdate = applyRealtimeChange(afterInsert, {
    eventType: "UPDATE",
    new: {
      id: "id-1",
      handle: "@Comment_1",
      wins: 4,
      last_episode: 3,
      updated_at: "2026-12-03T12:00:00Z",
      created_at: "2026-12-03T10:00:00Z"
    }
  });
  assert.equal(afterUpdate[0].handle, "@Comment_1");
  assert.equal(afterUpdate[0].wins, 4);

  const afterDelete = applyRealtimeChange(afterUpdate, {
    eventType: "DELETE",
    old: { id: "id-1" }
  });
  assert.deepEqual(
    afterDelete.map((item) => item.id),
    ["id-2"]
  );
});

test("formatScoreLabel and fighterColorForRank match explainer rules", () => {
  assert.equal(formatScoreLabel(0), "0 PTS");
  assert.equal(formatScoreLabel(-1), "0 PTS");
  assert.equal(formatScoreLabel(1), "+1 WIN");
  assert.equal(formatScoreLabel(4), "+4 WINS");
  assert.equal(fighterColorForRank(0), "#f59e0b");
  assert.equal(fighterColorForRank(5), "#f59e0b");
});
