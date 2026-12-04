export interface LeaderboardEntry {
  id: string;
  handle: string;
  wins: number;
  last_episode: number | null;
  updated_at: string;
  created_at: string;
}

export interface RealtimeLeaderboardPayload {
  eventType: string;
  new?: Partial<LeaderboardEntry> | null;
  old?: Partial<LeaderboardEntry> | null;
}

const FIGHTER_RING_COLORS = [
  "#f59e0b",
  "#ef4444",
  "#38bdf8",
  "#a855f7",
  "#22c55e"
] as const;

export function normalizeHandle(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const normalized = trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
  if (normalized.length < 2 || normalized.length > 32 || /\s/.test(normalized)) {
    return "";
  }
  return normalized;
}

export function sortEntries(entries: readonly LeaderboardEntry[]): LeaderboardEntry[] {
  return [...entries].sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    const timeDiff = Date.parse(b.updated_at) - Date.parse(a.updated_at);
    if (!Number.isNaN(timeDiff) && timeDiff !== 0) return timeDiff;
    return a.handle.localeCompare(b.handle);
  });
}

export function applyRealtimeChange(
  entries: readonly LeaderboardEntry[],
  payload: RealtimeLeaderboardPayload
): LeaderboardEntry[] {
  const eventType = payload.eventType.toUpperCase();

  if (eventType === "DELETE") {
    const targetId = payload.old?.id;
    if (!targetId) return sortEntries(entries);
    return sortEntries(entries.filter((item) => item.id !== targetId));
  }

  if (eventType === "INSERT" || eventType === "UPDATE") {
    const incoming = payload.new;
    if (!incoming?.id || typeof incoming.handle !== "string" || typeof incoming.wins !== "number") {
      return sortEntries(entries);
    }
    const nextRecord: LeaderboardEntry = {
      id: incoming.id,
      handle: incoming.handle,
      wins: incoming.wins,
      last_episode: incoming.last_episode ?? null,
      updated_at: incoming.updated_at ?? new Date().toISOString(),
      created_at: incoming.created_at ?? incoming.updated_at ?? new Date().toISOString()
    };
    const filtered = entries.filter((item) => item.id !== nextRecord.id);
    filtered.push(nextRecord);
    return sortEntries(filtered);
  }

  return sortEntries(entries);
}

export function formatScoreLabel(wins: number): string {
  if (!Number.isFinite(wins) || wins <= 0) return "0 PTS";
  const count = Math.trunc(wins);
  return count === 1 ? "+1 WIN" : `+${count} WINS`;
}

export function fighterColorForRank(index: number): string {
  return FIGHTER_RING_COLORS[index % FIGHTER_RING_COLORS.length];
}
