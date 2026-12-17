// Versus: up to eight devices play a match, paired with a six character code
// over net.js, per docs/STUN-p2p-spec.md. A guest that cannot reach the host
// directly tries once more through a Cloudflare TURN relay, per
// docs/CFTURN-p2p-spec.md; the host stays STUN only.
//
// Each device plays its own board, since a piece has to answer the keys at
// once, and all are dealt the same pieces from the host's seed. The host
// runs the match: it seats the players, picks the seed, starts the countdown
// and calls the result, the last one standing. Each guest sends its board to
// the host 20 times a second, and the host sends every board to every guest
// as often, which doubles as the heartbeat. Garbage travels inside those
// boards as a running total of rows sent to each seat, so a message that goes
// missing costs nothing: the next one carries the same totals. script.js does
// the playing, through window.uwuTetris.
//
// Messages, beyond the spec's hello, bye, full and old:
//
//   { type: "state", v, match, phase, seed, startIn, result, you, seats, out, players }
//                                     host to guest: the match and every board
//   { type: "board", match, board }   guest to host: the guest's board
//   { type: "rematch" }               guest to host: start the next match
//   { type: "chat", text }            guest to host: a chat message (js/chat.js)
//   { type: "chat", from, name, text } host to every guest: the cleaned message
//   { type: "chatSlow" }              host to one guest: over the rate limit
//   { type: "kicked" }                host to one guest: removed from the game
//
// Chat is relayed by the host and never stored. A guest's hello also carries
// pid, a hidden random per-browser id (js/player-id.js) that only the host
// reads, so a removed guest stays out after a reload. Version 3.
//
// A guest joins with { player } in its link's metadata, a stable id for the
// tab, so one that drops and comes back keeps its seat. Seats are 0 to 7,
// the host's 0; you is the guest's own. match is the
// match's id, 0 before the first. phase is "lobby", then "countdown",
// "playing" and "over" for each match. seats are the match's players and out
// those of them knocked out, in order. result is null until the match is
// over, then { winner: seat | null, why }. players is everyone in the
// session, [{ seat, on, board }], on false while a guest is away and board
// null until its first has come. A board is { match, cells, cur, score,
// lines, sent, over }, cells a 200 character string of piece letters, "G" for
// garbage and "." for empty, and sent the rows sent to each seat.

import {
  Host, Guest, generateCode, isValidCode, normaliseCode, CODE_LENGTH, PROTOCOL_VERSION,
  getRelayIceServers, isRelayed, RELAY_TIMEOUT_MS, describePeerError,
  HOST_SILENT_MS, REJOIN_FOR_MS, rejoinDelay, sameGuest,
} from "./net.js";
import { MatchSearch, formatWait } from "./matchmaking.js";
import { clientKey } from "./api.js";
import { validPlayerId } from "./player-id.js";
import { getSettings } from "./settings.js";
import { qrToSvg } from "./qr.js";
import { ChatRelay, createChat, readChat } from "./chat.js";
import { chatEnabled } from "./chat-core.js";
import { ONLINE_MATCH_KEY, packOnlineMatch, parseOnlineMatch } from "./onlinematch.js";
import { copyText, hydrateIcons, openModal, closeModal, isModalOpen } from "./ui.js";

const HOST_CODE_KEY = "uwutetris.hostCode";
const LAST_CODE_KEY = "uwutetris.lastCode";
// This tab's part in a session, "host" or "guest:CODE", so a reload picks
// the session up again by itself. Per tab, and gone when the tab closes.
const SESSION_KEY = "uwutetris.versus";
// This tab's id as a guest, per tab like the session, so two tabs on one
// device are two players.
const PLAYER_KEY = "uwutetris.player";
// The code that last needed the relay, per tab, so a reconnect to it skips
// the direct attempt it already knows fails.
const RELAY_KEY = "uwutetris.relayCode";
// The host's removed players' hidden ids, per tab, and the code they belong
// to, so a host reload that hosts the same code again keeps them.
const BANNED_KEY = "uwutetris.bannedPids";
const BANNED_CODE_KEY = "uwutetris.bannedCode";
// Relay credentials are fetched this long into a direct attempt that has not
// opened yet, so they are ready if it fails.
const PREFETCH_AFTER_MS = 5000;
const MAX_PLAYERS = 8; // the host and seven guests
const SNAPSHOT_MS = 50;
const TICK_MS = 250;
const COUNTDOWN_MS = 3000;
// A guest sends its board 20 times a second, so this much silence means it
// has gone. Long enough for a host tab the browser throttles to a tick a
// second.
const HOST_SILENCE_MS = 8000;
// Time, not missed snapshots: at 20 a second a few missed ones is an
// ordinary wifi stall.
const GUEST_STALE_MS = 2000;
const MAX_ID = 2 ** 31 - 1;
// Online matches: a host starts once the match is full, or after this long
// with at least two there; with nobody, it gives up.
const ONLINE_HOST_WAIT_MS = 30000;
// A guest may reach the broker before the host has registered, so
// peer-unavailable is retried this often, for this long.
const ONLINE_RETRY_MS = 2000;
const ONLINE_JOIN_WINDOW_MS = 20000;
const PEER_UNAVAILABLE = describePeerError({ type: "peer-unavailable" });

const COLS = 10;
const ROWS = 20;
const CELLS = /^[.IJLOSTZG]{200}$/;
const PLAYER_ID = /^[A-Za-z0-9]{1,32}$/;
const TYPES = ["I", "J", "L", "O", "S", "T", "Z"];
const PHASES = ["lobby", "countdown", "playing", "over"];
const WHYS = ["topout", "left", "abandoned"];

// Said when the direct attempt and the relay both failed, and when the direct
// attempt failed and the relay was unavailable: the same either way.
const UNREACHABLE =
  "Could not reach the host's device. Check the code is still the one on screen and that both of you are online, then try again. If it keeps failing, joining the same wifi or a hotspot usually works.";

const $ = (id) => document.getElementById(id);
const game = () => window.uwuTetris;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isSeat = (v) => isInt(v, 0, MAX_PLAYERS - 1);

let role = null; // "host" | "guest" | null
let host = null;
let guest = null;
let code = "";
let problem = ""; // what went wrong, said until the next attempt
let retriedTaken = false;
let reconnects = 0;
let lastState = 0; // guest: when the host's state last came
let rejoinSince = 0; // guest: when the host went away, while asking for it again
let rejoinStep = 0;
let rejoinTimer = null;
let storedRetryUntil = 0; // host: keep asking for the stored code until then (a reload)
// guest: "direct" (STUN only) or "relay" (STUN and TURN), the attempt under way.
let mode = "direct";
let attemptId = 0; // bumped to drop an attempt still waiting on the relay fetch
let prefetch = null; // relay credentials on their way, warmed by a slow direct attempt
let prefetchTimer = null;
let viaRelay = false; // guest: connected, and the selected pair is a relay
let wakeLock = null;
// host: the match, and the guests by seat: { id, peer, board, heard }, peer
// null while one is away. guest: the host's last state.
let matchState = lobby();
let seats = new Map();
let hostState = null;
// Online match: the search under way, how it is going, and the match found
// once it has. online is set from "Match found" until this tab leaves.
let search = null;
let searchInfo = { startedAt: 0, searching: 0, size: 2 };
let online = null; // { role, code, size, players, settings, at }
// An online match this tab can pick up again after a reload (js/onlinematch.js),
// and the guest's retry window for a host that may not be up yet.
let savedMatch = null;
let joining = null; // { at, resumed }
let resumedNote = ""; // host: said in the lobby after a reopen
let lastSaved = 0;
let findNote = ""; // said on the choose screen after a search failed
// Live chat: the host's rules (rate limit, who was removed) and the panel.
const relay = new ChatRelay();
let chat = null;
let peopleSig = "";

function lobby() {
  return { id: 0, phase: "lobby", seed: "", startAt: 0, result: null, seats: [], out: [] };
}

/* ---- storage ---- */

function read(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(storage, key, value) {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Kept for this page view only.
  }
}

function saveOnlineMatch(match) {
  savedMatch = { role: match.role, code: match.code, size: match.size, players: match.players, settings: match.settings };
  lastSaved = Date.now();
  write(sessionStorage, ONLINE_MATCH_KEY, packOnlineMatch(savedMatch, lastSaved));
}

// This tab is no longer in an online match, or it became an ordinary party
// under another code: nothing to reopen.
function dropOnline() {
  online = null;
  savedMatch = null;
  joining = null;
  resumedNote = "";
  write(sessionStorage, ONLINE_MATCH_KEY, null);
}

function storedCode(key) {
  const value = read(localStorage, key);
  return isValidCode(value) ? normaliseCode(value) : null;
}

let playerId = "";

function myPlayerId() {
  if (playerId) return playerId;
  const stored = read(sessionStorage, PLAYER_KEY);
  if (stored && PLAYER_ID.test(stored)) return (playerId = stored);
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  playerId = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  write(sessionStorage, PLAYER_KEY, playerId);
  return playerId;
}

/* ---- checking what arrives ---- */

// Distinct seats, at most all of them, or null.
function cleanSeats(list) {
  if (!Array.isArray(list) || list.length > MAX_PLAYERS || !list.every(isSeat)) return null;
  return new Set(list).size === list.length ? [...list] : null;
}

// A board from another device, rebuilt field by field so nothing unexpected
// rides along, or null if it is not one.
function cleanBoard(b) {
  if (!b || typeof b !== "object") return null;
  if (typeof b.cells !== "string" || !CELLS.test(b.cells)) return null;
  if (!isInt(b.match, 0, MAX_ID) || typeof b.over !== "boolean") return null;
  if (!isInt(b.score, 0, 1e9) || !isInt(b.lines, 0, 1e6)) return null;
  if (!Array.isArray(b.sent) || b.sent.length !== MAX_PLAYERS || !b.sent.every((n) => isInt(n, 0, 1e6))) return null;
  let cur = null;
  if (b.cur !== null) {
    const c = b.cur;
    if (!Array.isArray(c) || c.length !== 4 || !TYPES.includes(c[0])) return null;
    if (!isInt(c[1], 0, 3) || !isInt(c[2], -3, COLS) || !isInt(c[3], -4, ROWS)) return null;
    cur = [c[0], c[1], c[2], c[3]];
  }
  return { match: b.match, cells: b.cells, cur, score: b.score, lines: b.lines, sent: [...b.sent], over: b.over };
}

function cleanState(s) {
  if (!isInt(s.match, 0, MAX_ID) || !PHASES.includes(s.phase) || !isSeat(s.you)) return null;
  if (typeof s.seed !== "string" || s.seed.length > 32 || /\s/.test(s.seed)) return null;
  if (!isInt(s.startIn, 0, 10000)) return null;
  let result = null;
  if (s.result !== null) {
    const r = s.result;
    if (!r || !(r.winner === null || isSeat(r.winner)) || !WHYS.includes(r.why)) return null;
    result = { winner: r.winner, why: r.why };
  }
  const inMatch = cleanSeats(s.seats);
  const out = cleanSeats(s.out);
  if (!inMatch || !out) return null;
  if (!Array.isArray(s.players) || !s.players.length || s.players.length > MAX_PLAYERS) return null;
  const players = [];
  for (const p of s.players) {
    if (!p || !isSeat(p.seat) || typeof p.on !== "boolean") return null;
    if (players.some((q) => q.seat === p.seat)) return null;
    const board = p.board === null ? null : cleanBoard(p.board);
    if (p.board !== null && !board) return null;
    players.push({ seat: p.seat, on: p.on, board });
  }
  return {
    match: s.match,
    phase: s.phase,
    seed: s.seed,
    startIn: s.startIn,
    result,
    you: s.you,
    seats: inMatch,
    out,
    players,
  };
}

/* ---- the match, on any device ---- */

// This device's seat: the host's is 0.
function mySeat() {
  return role === "guest" ? (hostState?.you ?? -1) : 0;
}

// "won", "lost" or "none", from this device's side.
function resultFor(winner) {
  if (winner === null) return "none";
  return winner === mySeat() ? "won" : "lost";
}

// many: more than two in the match.
function whyText(result, why, winner, many) {
  if (why === "abandoned" || winner === null) return "The match was called off.";
  if (many) return result === "won" ? "You were the last one standing." : `Player ${winner + 1} was the last one standing.`;
  if (why === "left") return result === "won" ? "Your opponent left the match." : "You left the match.";
  return result === "won" ? "Your opponent topped out." : "You topped out first.";
}

function applyResult({ winner, why }, many) {
  const result = resultFor(winner);
  game().setMatchResult(result, whyText(result, why, winner, many));
}

// The other boards, for script.js to draw and take garbage from: everyone in
// the session but this device, in seat order.
function showOpponents(players, out) {
  const me = mySeat();
  game().setOpponents(
    players
      .filter((p) => p.seat !== me)
      .sort((a, b) => a.seat - b.seat)
      .map((p) => ({ ...p.board, seat: p.seat, away: !p.on, out: out.includes(p.seat) })),
  );
}

function closeVersusModal() {
  if (isModalOpen("versusModal")) closeModal("versusModal");
}

/* ---- hosting ---- */

function joinLink(c) {
  return `${location.origin}/?join=${c}`;
}

// given: the code an online match was found under. It is used as it is and
// never replaces this device's own host code.
// resume: { size, at } when this reopens an online match after a reload.
async function startHosting(given = null, resume = null) {
  closeAll({ type: "bye" });
  role = "host";
  problem = "";
  relay.reset();
  chat?.reset();
  write(sessionStorage, SESSION_KEY, given ? null : "host");
  if (given) {
    code = given;
  } else {
    const stored = storedCode(HOST_CODE_KEY);
    code = stored ?? generateCode();
    // After a reload the broker may still hold the code: ask for it again.
    if (stored && !storedRetryUntil) storedRetryUntil = Date.now() + ONLINE_JOIN_WINDOW_MS;
    write(localStorage, HOST_CODE_KEY, code);
  }
  // The same code again keeps its bans; a new game or code starts clean.
  if (read(sessionStorage, BANNED_CODE_KEY) === code) {
    try {
      relay.restorePids(JSON.parse(read(sessionStorage, BANNED_KEY)));
    } catch {
      // Nothing saved, or not readable.
    }
  } else {
    clearBans();
  }
  resumedNote = resume ? `Reopened your game. Players can rejoin with code ${code}.` : "";
  matchState = lobby();
  seats = new Map();
  game().setOpponents([]);
  $("vsCode").textContent = code;
  $("vsQr").innerHTML = qrToSvg(joinLink(code));
  $("vsCopyLabel").textContent = "Copy link";
  if (navigator.onLine === false) problem = "Playing someone online needs a connection to pair.";

  const mine = new Host({ maxGuests: MAX_PLAYERS - 1 });
  host = mine;
  render();
  mine.addEventListener("status", ({ detail }) => {
    if (host !== mine) return;
    if (detail.taken && resume) {
      // The broker may not have let go of the code since before the reload.
      if (Date.now() - resume.at < ONLINE_JOIN_WINDOW_MS) {
        problem = "";
        setTimeout(() => host === mine && startHosting(given, resume), ONLINE_RETRY_MS);
        render();
      } else {
        failOnline("Could not reopen your online match.", resume.size);
      }
      return;
    }
    if (detail.taken && online) {
      failOnline("That match's code was already taken.");
      return;
    }
    if (detail.taken && storedRetryUntil && Date.now() < storedRetryUntil) {
      problem = "";
      setTimeout(() => host === mine && startHosting(given, resume), ONLINE_RETRY_MS);
      render();
      return;
    }
    if (detail.taken && !retriedTaken) {
      // Another tab holds it, or the broker has not let go of it yet.
      retriedTaken = true;
      restartWithFreshCode();
      return;
    }
    if (detail.status === "waiting") {
      retriedTaken = false;
      storedRetryUntil = 0;
    }
    if (detail.status === "error") problem = detail.message;
    else problem = "";
    if (detail.status === "connected") acquireWakeLock();
    render();
  });
  mine.addEventListener("message", ({ detail }) => {
    if (host === mine) onHostMessage(detail.message, detail.from);
  });
  mine.addEventListener("leave", ({ detail }) => {
    if (host !== mine) return;
    const seat = seatOf(detail.id);
    if (seat) unseat(seat);
    render();
  });

  try {
    await mine.start(code);
  } catch {
    if (host !== mine) return;
    host = null;
    problem = "Could not load pairing. Check your connection.";
    render();
  }
}

function saveBans() {
  write(sessionStorage, BANNED_KEY, JSON.stringify(relay.pids()));
  write(sessionStorage, BANNED_CODE_KEY, code);
}

function clearBans() {
  write(sessionStorage, BANNED_KEY, null);
  write(sessionStorage, BANNED_CODE_KEY, null);
}

function restartWithFreshCode() {
  storedRetryUntil = 0;
  write(localStorage, HOST_CODE_KEY, null);
  startHosting();
}

const live = () => matchState.phase === "countdown" || matchState.phase === "playing";

// The seat a peer sits in, or 0 when it has none (0 is the host's own).
function seatOf(peer) {
  for (const [seat, p] of seats) if (p.peer === peer) return seat;
  return 0;
}

// The seat for a guest saying hello: its old one when it is coming back,
// otherwise the lowest free, or null when there is none.
function seatGuest(id, peer, pid = null) {
  for (const [seat, p] of seats) {
    if (!sameGuest(id, p.id, pid, p.pid) && p.peer !== peer) continue;
    p.peer = peer;
    p.pid = pid;
    p.heard = Date.now();
    return seat;
  }
  for (let seat = 1; seat < MAX_PLAYERS; seat++) {
    if (seats.has(seat)) continue;
    seats.set(seat, { id, peer, pid, board: null, heard: Date.now() });
    return seat;
  }
  return null;
}

// A guest gone away. Its seat is kept while the match it is in is played,
// so it can come back to its board; otherwise it is freed.
function unseat(seat) {
  const p = seats.get(seat);
  if (!p) return;
  p.peer = null;
  if (!(live() && matchState.seats.includes(seat) && !matchState.out.includes(seat))) seats.delete(seat);
}

// Guests here now, seated.
function guestsOn() {
  return [...seats.values()].filter((p) => p.peer).length;
}

function broadcast() {
  if (role !== "host" || !host || !guestsOn()) return;
  const s = matchState;
  const players = [{ seat: 0, on: true, board: game().snapshot() }];
  for (const [seat, p] of seats) players.push({ seat, on: Boolean(p.peer), board: p.board });
  const base = {
    type: "state",
    v: PROTOCOL_VERSION,
    match: s.id,
    phase: s.phase,
    seed: s.seed,
    startIn: s.phase === "countdown" ? Math.max(0, s.startAt - Date.now()) : 0,
    result: s.result,
    seats: s.seats,
    out: s.out,
    players,
  };
  for (const [seat, p] of seats) if (p.peer) host.send({ ...base, you: seat }, p.peer);
}

function startMatch() {
  if (role !== "host" || live()) return;
  if (!guestsOn()) {
    problem = "Nobody else is connected.";
    render();
    return;
  }
  // Those away when the last match ended give their seats up now.
  for (const [seat, p] of seats) if (!p.peer) seats.delete(seat);
  const [id] = crypto.getRandomValues(new Uint32Array(1));
  matchState = {
    id: 1 + (id % (MAX_ID - 1)),
    phase: "countdown",
    seed: game().newSeed(),
    startAt: Date.now() + COUNTDOWN_MS,
    result: null,
    seats: [0, ...[...seats.keys()].sort((a, b) => a - b)],
    out: [],
  };
  problem = "";
  game().startMatch(matchState.id, matchState.seed, COUNTDOWN_MS, 0);
  showOpponents(hostPlayers(), matchState.out);
  closeVersusModal();
  broadcast();
  render();
}

// A player of the match out of it. The match ends when one is left.
function knockOut(seat, why) {
  const s = matchState;
  if (!live() || !s.seats.includes(seat) || s.out.includes(seat)) return;
  s.out.push(seat);
  const left = s.seats.filter((x) => !s.out.includes(x));
  if (left.length <= 1) finishMatch(left[0] ?? null, why);
  else broadcast();
}

function finishMatch(winner, why) {
  if (!live()) return;
  matchState.phase = "over";
  matchState.result = { winner, why };
  applyResult(matchState.result, matchState.seats.length > 2);
  for (const [seat, p] of seats) if (!p.peer) seats.delete(seat);
  broadcast();
  render();
}

function onHostMessage(message, from) {
  if (message.type === "hello") {
    if (message.v !== PROTOCOL_VERSION) {
      host.send({ type: "old", v: PROTOCOL_VERSION }, from);
      return;
    }
    const player = host.links.get(from)?.metadata?.player;
    const id = typeof player === "string" && PLAYER_ID.test(player) ? player : from;
    const pid = validPlayerId(message.pid);
    if (relay.isBanned(id, from) || relay.isPidBanned(pid)) {
      // Removed by the host earlier in this session.
      host.send({ type: "kicked" }, from);
      setTimeout(() => host?.dropGuest(from), 300);
      return;
    }
    if (seatGuest(id, from, pid) === null) {
      // Every seat is held, some by players of the match who are away.
      host.send({ type: "full" }, from);
      setTimeout(() => host?.dropGuest(from), 500);
      return;
    }
    broadcast();
    render();
    return;
  }

  const seat = seatOf(from);
  if (!seat) return; // not seated: it has not said hello
  seats.get(seat).heard = Date.now();
  switch (message.type) {
    case "board": {
      const board = cleanBoard(message.board);
      if (board) onGuestBoard(seat, board);
      return;
    }
    case "rematch":
      startMatch();
      return;
    case "chat":
      relayChat(seat, seats.get(seat).id, message.text);
      return;
    case "bye":
      // Leaving on purpose: out of the match, and the seat is free.
      knockOut(seat, "left");
      seats.delete(seat);
      // The last guest gone: this code is spent.
      if (![...host.links.keys()].some((id) => id !== from)) {
        dropOnline();
        restartWithFreshCode();
      }
      else render();
      return;
    default:
      // Anything this build does not know: ignored, never thrown on.
      return;
  }
}

/* ---- chat and removing players ---- */

const nameOf = (seat) => `Player ${seat + 1}`;

// A message from a seat, the host's own included: cleaned, rate limited, then
// sent to every guest (the sender too) and shown here. Names are the host's.
function relayChat(seat, senderKey, raw) {
  if (role !== "host" || !host) return;
  const result = relay.accept(senderKey, raw);
  if (result.action === "slow") {
    if (seat === 0) chat?.slow();
    else host.send({ type: "chatSlow" }, seats.get(seat)?.peer);
    return;
  }
  if (result.action !== "send") return;
  const message = { type: "chat", from: seat, name: nameOf(seat), text: result.text };
  host.send(message);
  chat?.add({ ...message, self: seat === 0 });
}

// What the panel's Send does, on either end.
function sendChat(text) {
  if (!chatEnabled()) return;
  if (role === "host") relayChat(0, "host", text);
  else if (role === "guest" && guest?.status === "connected") guest.send({ type: "chat", text });
}

// Everyone in the session, for the panel's list.
function people() {
  if (role === "host") {
    return [{ seat: 0, name: nameOf(0), self: true, on: true }, ...[...seats].map(([seat, p]) => ({ seat, name: nameOf(seat), self: false, on: Boolean(p.peer) }))];
  }
  if (role === "guest" && hostState) {
    return hostState.players.map((p) => ({ seat: p.seat, name: nameOf(p.seat), self: p.seat === hostState.you, on: p.on }));
  }
  return [];
}

// Host only. The guest is told, then dropped, and neither its peer id nor its
// player id is seated again until this session ends.
function kickGuest(seat) {
  if (role !== "host" || !host) return;
  const p = seats.get(seat);
  if (!p) return;
  const peer = p.peer;
  relay.ban(p.id, peer);
  relay.banPid(p.pid);
  saveBans();
  knockOut(seat, "left");
  seats.delete(seat);
  chat?.system(`${nameOf(seat)} was removed`);
  if (peer) host.send({ type: "kicked" }, peer);
  const mine = host;
  setTimeout(() => {
    if (host !== mine) return;
    if (peer) host.dropGuest(peer);
    // The last guest gone: this code is spent, as when one leaves.
    if (!host.links.size) {
      dropOnline();
      restartWithFreshCode();
    } else render();
  }, 300);
  render();
}

// This device was removed by the host.
function onKicked() {
  leave();
  findNote = "The host removed you from the game.";
  openVersus();
}

function onGuestBoard(seat, board) {
  seats.get(seat).board = board;
  const s = matchState;
  if (!s.seats.includes(seat)) return;
  if (board.match !== s.id) {
    // Playing, and this guest is not: it reloaded and lost its board.
    if (s.phase === "playing") knockOut(seat, "left");
    return;
  }
  if (board.over) knockOut(seat, "topout");
}

// The guests as the state message has them, for the host's own card.
function hostPlayers() {
  return [...seats].map(([seat, p]) => ({ seat, on: Boolean(p.peer), board: p.board }));
}

/* ---- joining ---- */

// forceRelay skips the direct attempt, for testing the relay:
// uwuVersus.join(code, { forceRelay: true }) from the console.
async function join(input, { forceRelay = false } = {}) {
  const c = normaliseCode(input);
  if (!isValidCode(c)) {
    problem = `A code is ${CODE_LENGTH} characters.`;
    render();
    $("vsJoinInput").focus();
    return;
  }
  if (role !== "guest" || code !== c) {
    reconnects = 0;
    chat?.reset();
  }
  closeAll();
  role = "guest";
  code = c;
  problem = navigator.onLine === false ? "Playing someone online needs a connection to pair." : "";
  hostState = null;
  lastState = 0;
  // An online match is picked up again from its own key, not this one.
  write(sessionStorage, SESSION_KEY, savedMatch ? null : `guest:${c}`);

  // Straight to the relay if this code needed it last time in this tab.
  const relayFirst = forceRelay || read(sessionStorage, RELAY_KEY) === c;
  await attempt(relayFirst ? "relay" : "direct");
}

// One attempt at the host: STUN only, or with the relay. The relay attempt
// waits for credentials first, and is dropped if anything else started since.
async function attempt(nextMode) {
  const id = ++attemptId;
  mode = nextMode;
  viaRelay = false;
  clearTimeout(prefetchTimer);
  guest?.close();
  guest = null;
  render();

  let iceServers; // undefined: STUN only
  if (mode === "relay") {
    iceServers = await (prefetch || getRelayIceServers());
    prefetch = null;
    if (id !== attemptId) return;
    if (!iceServers) {
      // Relay unavailable: said exactly as when there is no relay at all.
      // Forgotten for this code, so Retry tries the direct path again.
      write(sessionStorage, RELAY_KEY, null);
      if (rejoinSince) {
        scheduleRejoin();
        return;
      }
      problem = UNREACHABLE;
      render();
      return;
    }
  }

  const mine = new Guest();
  guest = mine;
  render();
  mine.addEventListener("status", ({ detail }) => {
    if (guest === mine) onGuestStatus(detail);
  });
  mine.addEventListener("message", ({ detail }) => {
    if (guest === mine) onGuestMessage(detail.message);
  });

  try {
    await mine.connect(code, { player: myPlayerId() }, {
      iceServers,
      timeoutMs: mode === "relay" ? RELAY_TIMEOUT_MS : undefined,
    });
    write(localStorage, LAST_CODE_KEY, code);
  } catch {
    if (guest !== mine) return;
    guest = null;
    problem = "Could not load pairing. Check your connection.";
    render();
  }
}

function onGuestStatus({ status, message }) {
  if (status === "connecting" && mode === "direct") {
    // Warm the relay credentials while a slow direct attempt still runs.
    clearTimeout(prefetchTimer);
    const mine = guest;
    prefetchTimer = setTimeout(() => {
      if (guest === mine && mode === "direct" && mine?.status === "connecting") prefetch = getRelayIceServers();
    }, PREFETCH_AFTER_MS);
  }

  // The one retry, through the relay. Only unreachable leads here: a wrong
  // code or a broker error would fail through a relay just the same. The
  // user stays on "connecting" in between, never sees unreachable.
  if (status === "unreachable" && mode === "direct") {
    attempt("relay");
    return;
  }

  // Asking again for a host that is gone: a refusal now, such as the code not
  // being registered yet, only means ask again.
  if (rejoinSince && (status === "error" || status === "unreachable")) {
    guest?.close();
    guest = null;
    scheduleRejoin();
    return;
  }

  // An online host may not have registered with the broker yet.
  if (status === "error" && message === PEER_UNAVAILABLE && joining && !hostState) {
    if (Date.now() - joining.at < ONLINE_JOIN_WINDOW_MS) {
      guest?.close();
      guest = null;
      problem = "";
      const id = ++attemptId;
      setTimeout(() => {
        if (joining && role === "guest" && !guest && attemptId === id) join(code);
      }, ONLINE_RETRY_MS);
      render();
      return;
    }
    if (joining.resumed) {
      // Reopened after a reload and the host is not there: the normal error.
      problem = message;
      dropOnline();
    } else {
      problem = "Could not reach the match's host.";
    }
    render();
    return;
  }

  if (status === "connected") {
    stopRejoin();
    joining = null;
    clearTimeout(prefetchTimer);
    write(sessionStorage, RELAY_KEY, mode === "relay" ? code : null);
    reconnects = 0;
    problem = "";
    acquireWakeLock();
    if (mode === "relay") {
      // The STUN entries stay in a relay attempt, so a direct pair can win.
      const mine = guest;
      isRelayed(mine?.link).then((relayed) => {
        if (guest !== mine || mine.status !== "connected") return;
        viaRelay = relayed;
        render();
      });
    }
  } else if (status === "dropped") {
    if (hostState) {
      hostGone();
      return;
    }
    // Probably coming back: try again quietly a few times.
    if (reconnects < 3) {
      reconnects++;
      setTimeout(() => role === "guest" && guest?.status === "dropped" && join(code), 1500);
    } else {
      problem = "The connection dropped.";
    }
  } else if (status === "unreachable") {
    problem = UNREACHABLE;
    if (joining?.resumed) dropOnline();
  } else if (status === "error") {
    problem = message;
    if (joining?.resumed) dropOnline();
  }
  render();
}

// The host is gone (reloading, closed or silent): hang up the dead link and
// keep asking for the same code, 1.5s, 3s, then every 5s, for two minutes.
function stopRejoin() {
  clearTimeout(rejoinTimer);
  rejoinSince = 0;
  rejoinStep = 0;
}

function hostGone() {
  if (role !== "guest") return;
  guest?.close();
  guest = null;
  if (!rejoinSince) rejoinSince = Date.now();
  scheduleRejoin();
}

function scheduleRejoin() {
  clearTimeout(rejoinTimer);
  if (!rejoinSince || role !== "guest") return;
  if (Date.now() - rejoinSince > REJOIN_FOR_MS) {
    // Out of patience: the existing Try again button takes over.
    stopRejoin();
    if (online) {
      leave();
      findNote = "Could not reach the match's host.";
      openVersus();
      return;
    }
    problem = "Could not reach the host. Try again.";
  } else {
    rejoinTimer = setTimeout(() => role === "guest" && rejoinSince && join(code), rejoinDelay(rejoinStep++));
  }
  render();
}

// The host left on purpose: the first screen, not a frozen board.
function hostLeft() {
  leave();
  findNote = "The host left the game.";
  openVersus();
}

function onGuestMessage(message) {
  switch (message.type) {
    case "bye":
      hostLeft();
      return;
    case "host-reload":
      hostGone();
      return;
    case "state": {
      const s = cleanState(message);
      if (!s) return;
      lastState = Date.now();
      hostState = s;
      followHost(s);
      render();
      return;
    }
    case "chat": {
      const m = chatEnabled() ? readChat(message, isSeat) : null;
      if (m) chat?.add({ ...m, self: m.from === mySeat() });
      return;
    }
    case "chatSlow":
      chat?.slow();
      return;
    case "kicked":
      onKicked();
      return;
    case "full":
      // Closed here, so the host closing the link is not retried as a drop.
      stopRejoin();
      guest?.close();
      problem = `That match already has ${MAX_PLAYERS} players.`;
      render();
      return;
    case "old":
      problem = "The host's device is on a different version. Reload every device and try again.";
      render();
      return;
    default:
      return;
  }
}

function followHost(s) {
  const g = game();
  if (s.phase === "countdown" && g.matchId() !== s.match && s.seats.includes(s.you)) {
    g.startMatch(s.match, s.seed, s.startIn, s.you);
    closeVersusModal();
  }
  // Drawn whether or not this device is in the match: one that joined
  // during it watches.
  showOpponents(s.players, s.out);
  const mine = g.matchId();
  if (mine !== s.match) {
    // The host moved on, or reloaded and forgot the match.
    if (mine) g.setMatchResult("none", whyText("none", "abandoned", null, false));
    return;
  }
  if (s.phase === "over" && s.result) applyResult(s.result, s.seats.length > 2);
}

/* ---- online matches ---- */

function endOnline() {
  search?.cancel();
  search = null;
  dropOnline();
  findNote = "";
}

function findMatch(size = Number($("vsSize").value) || 2) {
  endOnline();
  if (role) leave();
  const mine = new MatchSearch({
    clientKey: clientKey(),
    size,
    code: generateCode(),
    name: getSettings().name ?? "",
    settings: { mode: "Versus" },
  });
  search = mine;
  searchInfo = { startedAt: Date.now(), searching: 0, size };
  mine.addEventListener("status", ({ detail }) => {
    if (search === mine) searchInfo.searching = detail.searching;
  });
  mine.addEventListener("error", ({ detail }) => {
    if (search !== mine) return;
    search = null;
    findNote = detail.message;
    render();
  });
  mine.addEventListener("matched", ({ detail }) => {
    if (search !== mine) return;
    search = null;
    online = { ...detail, at: Date.now() };
    saveOnlineMatch(detail);
    if (detail.role === "host") startHosting(detail.code);
    else {
      joining = { at: Date.now(), resumed: false };
      join(detail.code);
    }
  });
  mine.start();
  render();
}

// An online match that cannot go on: back to the start, with the reason and
// a way to search again.
function failOnline(message, givenSize) {
  const size = givenSize ?? online?.size ?? 2;
  leave();
  findNote = `${message} Search for another match below.`;
  $("vsSize").value = String(size);
  render();
}

/* ---- every device ---- */

function closeAll(farewell) {
  attemptId++;
  clearTimeout(prefetchTimer);
  prefetch = null;
  viaRelay = false;
  host?.close(farewell);
  host = null;
  guest?.close();
  guest = null;
}

function leave() {
  if (role === "host") {
    host?.close({ type: "bye" });
    host = null;
    seats = new Map();
  } else if (role === "guest") {
    stopRejoin();
    attemptId++;
    clearTimeout(prefetchTimer);
    prefetch = null;
    viaRelay = false;
    guest?.leave();
    guest = null;
    write(localStorage, LAST_CODE_KEY, null);
    write(sessionStorage, RELAY_KEY, null);
  }
  role = null;
  problem = "";
  dropOnline();
  hostState = null;
  matchState = lobby();
  write(sessionStorage, SESSION_KEY, null);
  clearBans();
  relay.reset();
  chat?.reset();
  releaseWakeLock();
  game().endVersus();
  render();
}

// Asked for by Rematch, R or Play again on the game over screen, in a session.
function onRematch() {
  if (role === "host") startMatch();
  else if (role === "guest" && guest?.status === "connected") guest.send({ type: "rematch" });
}

// The host's own board topping out puts it out of the match.
function onGameOver(event) {
  if (role !== "host" || !event.detail.match || event.detail.match !== matchState.id) return;
  knockOut(0, "topout");
}

// "Player 3", "Players 3 and 5", "Players 2, 3 and 5".
function playerNames(list) {
  const n = list.map((seat) => seat + 1);
  if (n.length === 1) return `Player ${n[0]}`;
  return `Players ${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

// { tone, long, short }: the modal's line and the opponents' card's.
function statusLine() {
  const line = baseStatusLine();
  if (online && role) line.short = `Online, ${line.short.toLowerCase()}`;
  return line;
}

function baseStatusLine() {
  if (role === null && findNote) return { tone: "error", long: findNote, short: "" };
  if (role === "host") {
    if (!host) return { tone: "error", long: problem || "Not hosting.", short: "Not connected" };
    if (problem) return { tone: "error", long: problem, short: "Problem" };
    // idle: still loading PeerJS, before it says connecting.
    if (host.status === "idle" || host.status === "connecting") {
      return { tone: "busy", long: "Setting up the code.", short: "Setting up" };
    }
    const s = matchState;
    const away = live() ? s.seats.filter((seat) => seat && !s.out.includes(seat) && !seats.get(seat)?.peer) : [];
    if (away.length) {
      const who = s.seats.length === 2 ? "Your opponent" : playerNames(away);
      return {
        tone: "warn",
        long: `${who} disconnected. They can rejoin with ${code}.`,
        short: `${who} disconnected`,
      };
    }
    if (!guestsOn()) {
      if (resumedNote) return { tone: "busy", long: resumedNote, short: `Waiting, code ${code}` };
      if (online) return { tone: "busy", long: "Waiting for the other players to connect. The match starts when everyone is here, or after 30 seconds.", short: "Waiting for players" };
      return { tone: "busy", long: "Waiting for other devices. Share the code, the link or the QR code.", short: `Waiting, code ${code}` };
    }
    const count = guestsOn() + 1;
    return { tone: "ok", long: phaseText(s.phase, true, count), short: `${count} players` };
  }
  if (role === "guest") {
    if (problem) return { tone: "error", long: problem, short: "Problem" };
    if (rejoinSince) return { tone: "warn", long: "Host disconnected. Reconnecting.", short: "Host disconnected" };
    const status = guest?.status;
    if (status === "connected" && hostState && Date.now() - lastState < GUEST_STALE_MS) {
      const relay = viaRelay ? " Connected via relay." : "";
      return {
        tone: "ok",
        long: `You are player ${hostState.you + 1}.${relay} ${phaseText(hostState.phase, false, hostState.players.length)}`,
        short: `Player ${hostState.you + 1}${viaRelay ? ", via relay" : ""}`,
      };
    }
    if (status === "connected" && hostState) return { tone: "warn", long: "The connection looks stale.", short: "Connection stale" };
    // No guest and no problem: a relay attempt waiting on its credentials.
    if (!guest || status === "idle" || status === "connecting" || status === "dropped" || status === "connected") {
      if (mode === "relay") return { tone: "busy", long: "Trying another route...", short: "Trying another route" };
      return { tone: "busy", long: `Connecting to ${code}.`, short: "Connecting" };
    }
    return { tone: "error", long: "Not connected.", short: "Not connected" };
  }
  return { tone: "busy", long: "", short: "" };
}

function phaseText(phase, hosting, count) {
  const ready = count > 2 ? "everyone is ready" : "you are both ready";
  switch (phase) {
    case "countdown":
      return "Starting.";
    case "playing":
      return "Playing.";
    case "over":
      return hosting ? `${count} players. Start the next match when ${ready}.` : "Rematch, or wait for the host.";
    default:
      return hosting ? `${count} players. Start the match when ${ready}.` : "Waiting for the host to start the match.";
  }
}

const put = (el, text) => {
  if (el.textContent !== text) el.textContent = text;
};

function render() {
  const line = statusLine();
  const status = $("vsStatus");
  put(status, line.long);
  status.dataset.tone = line.tone;

  const hosting = role === "host";
  $("vsChoose").hidden = role !== null || Boolean(search);
  $("vsSearch").hidden = !search;
  if (search) {
    put($("vsSearchText"), `Searching for players... ${formatWait(Date.now() - searchInfo.startedAt)}`);
    const n = searchInfo.searching;
    put($("vsSearchOthers"), n ? `${n} other${n === 1 ? " is" : "s are"} searching for a ${searchInfo.size} player match.` : `Nobody else is searching for a ${searchInfo.size} player match yet.`);
  }
  $("vsFound").hidden = !(online && role);
  if (online) {
    put($("vsFoundPlayers"), online.players.length ? `Players: ${online.players.map((p) => p.name || "Player").join(", ")}` : "");
    const opts = Object.entries(online.settings).map(([k, v]) => `${k}: ${v}`).join(", ");
    put($("vsFoundOptions"), opts ? `Host's options: ${opts}` : "");
  }
  $("vsAgainBtn").hidden = !(online && role === "guest" && problem && guest?.status !== "connected");
  $("vsHostView").hidden = !hosting || Boolean(online);
  $("vsStartBtn").hidden = !(hosting && guestsOn() && !live());
  put($("vsStartBtn"), matchState.id ? "Start the next match" : "Start the match");
  $("vsRetryBtn").hidden = !(role === "guest" && !online && problem && guest?.status !== "connected");
  $("vsLeaveBtn").hidden = role === null;
  put($("vsLeaveBtn"), hosting ? "Stop hosting" : "Leave");

  const inSession = role === "host" ? guestsOn() > 0 || seats.size > 0 : role === "guest" && guest?.status === "connected" && Boolean(hostState);
  chat?.setActive(inSession);
  const list = people();
  const sig = JSON.stringify([role, list]);
  if (sig !== peopleSig) {
    peopleSig = sig;
    chat?.refresh();
    paintPlayers(hosting ? list.filter((p) => !p.self) : []);
  }

  document.body.classList.toggle("versus", role !== null);
  $("oppCard").hidden = role === null;
  $("oppStatus").dataset.tone = line.tone;
  put($("oppStatusText"), line.short);
  // The boards and their scores are script.js's to draw: in a replay it
  // shows them as they were, not as they are.
}

// The host's list in the versus window, with a button to remove each guest.
function paintPlayers(others) {
  const ul = $("vsPlayers");
  ul.hidden = others.length === 0;
  ul.replaceChildren(
    ...others.map((p) => {
      const li = document.createElement("li");
      li.className = "vs-player";
      const label = document.createElement("span");
      label.textContent = p.on ? p.name : `${p.name} (away)`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chat-mini";
      btn.textContent = "Remove";
      btn.setAttribute("aria-label", `Remove ${p.name}`);
      btn.addEventListener("click", () => {
        if (window.confirm(`Remove ${p.name}?`)) kickGuest(p.seat);
      });
      li.append(label, btn);
      return li;
    }),
  );
}

/* ---- the screen ---- */

async function acquireWakeLock() {
  try {
    if (!wakeLock && "wakeLock" in navigator && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    }
  } catch {
    // Refused or unsupported: the screen may sleep, nothing else changes.
  }
}

function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function tick() {
  const now = Date.now();
  if (role === "host" && host) {
    // A guest silent this long has probably gone; its seat reopens, or
    // waits for it while its match is played.
    for (const [seat, p] of seats) {
      if (!p.peer || now - p.heard <= HOST_SILENCE_MS) continue;
      host.dropGuest(p.peer);
      unseat(seat);
    }
    if (matchState.phase === "countdown" && now >= matchState.startAt) matchState.phase = "playing";
    if (online?.role === "host" && !matchState.id) {
      const total = guestsOn() + 1;
      const waited = now - online.at;
      if (total >= online.size || (total >= 2 && waited >= ONLINE_HOST_WAIT_MS)) startMatch();
      else if (waited >= ONLINE_HOST_WAIT_MS) failOnline("Nobody joined your match.");
    }
  }
  // The host's state is the heartbeat: silent this long, it is gone.
  if (role === "guest" && guest?.status === "connected" && hostState && now - lastState > HOST_SILENT_MS) hostGone();
  // The match is remembered for 15 minutes from the last time this tab was in it.
  if (savedMatch && role && now - lastSaved > 60000) saveOnlineMatch(savedMatch);
  if (role || search) render();
}

// The steady beat both ways, which doubles as each end's heartbeat.
function beat() {
  if (role === "host") {
    broadcast();
    if (host) showOpponents(hostPlayers(), matchState.out);
  } else if (role === "guest" && guest?.status === "connected") {
    guest.send({ type: "board", match: game().matchId(), board: game().snapshot() });
  }
}

export function openVersus() {
  if (role === "guest" || !role) {
    const field = $("vsJoinInput");
    if (!field.value) field.value = code || storedCode(LAST_CODE_KEY) || "";
  }
  render();
  openModal("versusModal");
}

// joinCode is from a join link (?join=CODE): the modal opens and joins it.
export function initVersus({ joinCode } = {}) {
  $("versusBtn").addEventListener("click", openVersus);
  $("vsHostBtn").addEventListener("click", () => {
    endOnline();
    startHosting();
  });
  $("vsJoinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    endOnline();
    join($("vsJoinInput").value);
  });
  $("vsFindForm").addEventListener("submit", (e) => {
    e.preventDefault();
    findMatch();
  });
  $("vsCancelSearch").addEventListener("click", () => {
    endOnline();
    render();
  });
  $("vsAgainBtn").addEventListener("click", () => {
    const size = online?.size ?? 2;
    leave();
    findMatch(size);
  });
  $("vsJoinInput").addEventListener("input", (e) => {
    const c = normaliseCode(e.target.value);
    if (c !== e.target.value) e.target.value = c;
  });
  $("vsCopyLink").addEventListener("click", async () => {
    $("vsCopyLabel").textContent = (await copyText(joinLink(code))) ? "Copied" : "Copy failed";
  });
  $("vsNewCode").addEventListener("click", () => {
    if (role === "host") {
      dropOnline();
      restartWithFreshCode();
    }
  });
  $("vsStartBtn").addEventListener("click", startMatch);
  $("vsRetryBtn").addEventListener("click", () => join(code));
  $("vsLeaveBtn").addEventListener("click", leave);

  document.addEventListener("tetris:rematch", onRematch);
  document.addEventListener("tetris:over", onGameOver);

  setInterval(beat, SNAPSHOT_MS);
  setInterval(tick, TICK_MS);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (role === "host" ? guestsOn() : guest?.status === "connected") acquireWakeLock();
    // Back from the background with a channel that died meanwhile.
    if (role === "guest" && guest?.status === "dropped") join(code);
    else if (role === "guest" && rejoinSince) {
      clearTimeout(rejoinTimer);
      rejoinStep = 0;
      join(code);
    }
  });
  // A host that reloads or closes tells its guests, who then keep asking.
  window.addEventListener("pagehide", () => {
    if (role !== "host" || !host) return;
    // An ordinary party with guests or a match on: reopened on this code after the reload.
    if (!online && (guestsOn() || matchState.phase !== "lobby")) {
      write(sessionStorage, ONLINE_MATCH_KEY, packOnlineMatch({ role: "host", code, size: Math.max(2, guestsOn() + 1), players: [], settings: {} }));
    }
    host.send({ type: "host-reload" });
  });

  hydrateIcons($("versusModal"));
  chat = createChat({ send: sendChat, people, canKick: () => role === "host", kick: kickGuest });
  hydrateIcons();

  // Closing the panel ends a search.
  new MutationObserver(() => {
    if (search && !isModalOpen("versusModal")) {
      endOnline();
      render();
    }
  }).observe($("versusModal"), { attributes: true, attributeFilter: ["class", "hidden"] });

  // For testing the relay on purpose (docs/CFTURN-p2p-spec.md):
  // uwuVersus.join("CODE", { forceRelay: true }).
  window.uwuVersus = { join: (c, options) => { endOnline(); return join(c, options); } };

  // A join link, then this tab's session from before a reload.
  const linked = normaliseCode(joinCode);
  const session = read(sessionStorage, SESSION_KEY) ?? "";
  const match = parseOnlineMatch(read(sessionStorage, ONLINE_MATCH_KEY));
  if (!match || linked) write(sessionStorage, ONLINE_MATCH_KEY, null);
  if (linked) {
    $("vsJoinInput").value = linked;
    openVersus();
    join(linked);
  } else if (match) {
    // An online match, reopened as an ordinary party. Never a new search.
    saveOnlineMatch(match);
    if (match.role === "host") {
      startHosting(match.code, { size: match.size, at: Date.now() });
      openVersus();
    } else {
      joining = { at: Date.now(), resumed: true };
      join(match.code);
    }
  } else if (session === "host") {
    startHosting();
  } else if (session.startsWith("guest:") && isValidCode(session.slice(6))) {
    join(session.slice(6));
  }
}
