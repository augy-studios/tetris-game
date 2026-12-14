// A browser's skill for online matches: its percentile (0 lowest, 1 best)
// among the leaderboard's best scores, from the games this client_key played
// and put on the leaderboard (uwutetris_match_skill, migrations/004). Only
// server data is used, never anything the browser sends. Null when it has no
// ranked games, or when the function is not applied yet.

import { rpc } from "./supabase.js";

export async function skillFor(clientKey) {
  try {
    const value = await rpc("uwutetris_match_skill", { p_client_key: clientKey });
    const n = typeof value === "number" ? value : Number(value);
    return value === null || value === undefined || !Number.isFinite(n) ? null : Math.min(1, Math.max(0, n));
  } catch {
    return null;
  }
}
