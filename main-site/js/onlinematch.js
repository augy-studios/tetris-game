// What a tab remembers about an online match, so a reload can pick it up again
// as an ordinary party: the host reopens the same code, the guests rejoin it.
// Kept in sessionStorage by versus.js under one key, for 15 minutes from the
// last time this tab was in the match. No DOM here, so it runs under node.

import { isValidCode } from "./net.js";

export const ONLINE_MATCH_KEY = "uwutetris.onlineMatch";
export const ONLINE_RESUME_MS = 15 * 60 * 1000;

// The value to store for a match.
export function packOnlineMatch({ role, code, size, players, settings }, now = Date.now()) {
  return JSON.stringify({ role, code, size, players, settings, at: now });
}

// The match stored in `raw`, checked, or null when there is none, it is not
// one this build wrote, or it is older than 15 minutes.
export function parseOnlineMatch(raw, now = Date.now()) {
  if (typeof raw !== "string" || !raw) return null;
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  if (m.role !== "host" && m.role !== "guest") return null;
  if (typeof m.code !== "string" || !isValidCode(m.code)) return null;
  if (!Number.isInteger(m.size) || m.size < 2 || m.size > 16) return null;
  if (!Number.isFinite(m.at) || now - m.at > ONLINE_RESUME_MS || m.at - now > 60000) return null;
  const players = Array.isArray(m.players)
    ? m.players.slice(0, 16).map((p) => ({ name: String(p?.name ?? "").slice(0, 40), host: p?.host === true }))
    : [];
  const settings = m.settings && typeof m.settings === "object" && !Array.isArray(m.settings) ? m.settings : {};
  return { role: m.role, code: m.code, size: m.size, players, settings, at: m.at };
}
