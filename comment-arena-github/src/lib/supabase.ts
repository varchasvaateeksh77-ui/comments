import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { sortEntries, type LeaderboardEntry, type RealtimeLeaderboardPayload } from "./leaderboard";

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || "").trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

function hasRealValue(value: string, placeholder: string): boolean {
  return Boolean(value) && !value.includes(placeholder);
}

export const isSupabaseConfigured =
  hasRealValue(supabaseUrl, "your-project-ref") &&
  hasRealValue(supabaseAnonKey, "your-supabase-anon-key");

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      },
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    })
  : null;

export async function fetchLeaderboardEntries(): Promise<{
  entries: LeaderboardEntry[];
  error: string | null;
}> {
  if (!supabase) {
    return { entries: [], error: null };
  }

  const { data, error } = await supabase
    .from("leaderboard_entries")
    .select("id, handle, wins, last_episode, updated_at, created_at")
    .order("wins", { ascending: false })
    .order("updated_at", { ascending: false })
    .order("handle", { ascending: true });

  if (error) {
    return { entries: [], error: "Unable to load live standings right now." };
  }

  return {
    entries: sortEntries((data ?? []) as LeaderboardEntry[]),
    error: null
  };
}

export function subscribeLeaderboard(
  onChange: (payload: RealtimeLeaderboardPayload) => void,
  onStatus: (status: string) => void
): (() => void) | null {
  if (!supabase) return null;

  const client = supabase;
  const channel: RealtimeChannel = client
    .channel("leaderboard-live")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "leaderboard_entries"
      },
      (payload) => {
        onChange({
          eventType: payload.eventType,
          new: (payload.new as Partial<LeaderboardEntry> | undefined) ?? null,
          old: (payload.old as Partial<LeaderboardEntry> | undefined) ?? null
        });
      }
    )
    .subscribe((status) => {
      onStatus(status);
    });

  return () => {
    void client.removeChannel(channel);
  };
}
