// Live chat for versus: the relay rules the host applies, and the panel.
//
// Peer to peer only. A guest sends { type: "chat", text } to the host; the host
// cleans it (chat-core.js), rate limits it per sender and relays
// { type: "chat", from, name, text } to every guest, the sender included, and
// shows it itself. Nothing goes to a server and nothing outlives the session.
// A host that has chat switched off for its own screen still relays.
//
// ChatRelay has no DOM and is what scripts/test-chat.mjs tests. createChat()
// builds the panel and touches the DOM only when it is called.

import { validPlayerId } from "./player-id.js";
import { cleanChat, makeRateLimit, QUICK_CHAT, CHAT_MAX, CHAT_KEEP, chatEnabled } from "./chat-core.js";

export const MAX_BANNED_PIDS = 50;

// The host's side: what to do with a message that came in, and who is
// refused for the rest of the session.
export class ChatRelay {
  constructor(limit = makeRateLimit()) {
    this.limit = limit;
    this.banned = new Set();
    // Hidden per-browser player ids of removed guests (js/player-id.js).
    // Host only: never relayed, shown, logged or sent anywhere.
    this.bannedPids = new Set();
  }

  banPid(pid) {
    if (!validPlayerId(pid)) return;
    this.bannedPids.delete(pid);
    this.bannedPids.add(pid);
    while (this.bannedPids.size > MAX_BANNED_PIDS) this.bannedPids.delete(this.bannedPids.values().next().value);
  }

  isPidBanned(pid) {
    return Boolean(validPlayerId(pid)) && this.bannedPids.has(pid);
  }

  pids() {
    return [...this.bannedPids];
  }

  // Put saved ids back, as when the host reloads and hosts the same code.
  restorePids(list) {
    for (const pid of Array.isArray(list) ? list : []) this.banPid(pid);
  }

  // Refuse these ids (a peer id, a stable player id) from now on.
  ban(...ids) {
    for (const id of ids) if (typeof id === "string" && id) this.banned.add(id);
  }

  isBanned(...ids) {
    return ids.some((id) => typeof id === "string" && this.banned.has(id));
  }

  // { action: "drop" } for anything unusable, { action: "slow" } when the
  // sender is over its limit, { action: "send", text } with the cleaned text.
  accept(senderId, raw, now = Date.now()) {
    if (typeof raw !== "string") return { action: "drop" };
    const text = cleanChat(raw);
    if (text === null) return { action: "drop" };
    if (!this.limit.allow(senderId, now)) return { action: "slow" };
    return { action: "send", text };
  }

  reset() {
    this.limit = makeRateLimit();
    this.banned.clear();
    this.bannedPids.clear();
  }
}

// A message from the host, checked again on a guest. Null when unusable.
export function readChat(message, isSeat) {
  if (!message || !isSeat(message.from)) return null;
  const text = cleanChat(message.text);
  if (text === null) return null;
  const name = typeof message.name === "string" ? message.name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  return { from: message.from, name: name || `Player ${message.from + 1}`, text };
}

const $ = (id) => document.getElementById(id);

// The panel. Callbacks:
//   send(text)        a message to send (already cleaned here)
//   people()          [{ seat, name, self, on }] everyone in the session
//   canKick()         true on the host
//   kick(seat)        the host removing a guest
// Returns { add, system, slow, setActive, reset, refresh, onPeopleChanged }.
export function createChat({ send, people, canKick, kick }) {
  const root = $("chatPanel");
  const button = $("chatBtn");
  const badge = $("chatBadge");
  const list = $("chatLog");
  const form = $("chatForm");
  const input = $("chatInput");
  const count = $("chatCount");
  const note = $("chatNote");
  const peopleList = $("chatPeople");
  const quick = $("chatQuick");

  const muted = new Set(); // seats, this device, this session
  let messages = []; // { from, name, text, self, system }
  let unread = 0;
  let active = false;
  let open = false;
  let noteTimer = 0;

  const enabled = () => chatEnabled();
  const visible = () => active && enabled();

  function say(text) {
    note.textContent = text;
    clearTimeout(noteTimer);
    if (text) noteTimer = setTimeout(() => (note.textContent = ""), 4000);
  }

  function paint() {
    button.hidden = !visible();
    root.hidden = !(visible() && open);
    button.setAttribute("aria-expanded", String(visible() && open));
    badge.hidden = !(unread > 0 && !open);
    badge.textContent = unread > 9 ? "9+" : String(unread);
    button.setAttribute("aria-label", unread > 0 && !open ? `Chat, ${unread} unread` : "Chat");
    if (root.hidden) return;

    const shown = messages.filter((m) => m.system || m.self || !muted.has(m.from));
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    list.replaceChildren(
      ...shown.map((m) => {
        const li = document.createElement("li");
        li.className = m.system ? "chat-line chat-system" : m.self ? "chat-line chat-own" : "chat-line";
        if (m.system) {
          li.textContent = m.text;
        } else {
          const who = document.createElement("span");
          who.className = "chat-name";
          who.textContent = `${m.name}: `;
          const body = document.createElement("span");
          body.textContent = m.text;
          li.append(who, body);
        }
        return li;
      }),
    );
    if (stick) list.scrollTop = list.scrollHeight;
    paintPeople();
  }

  function paintPeople() {
    if (root.hidden) return;
    const others = people().filter((p) => !p.self);
    peopleList.replaceChildren(
      ...others.map((p) => {
        const li = document.createElement("li");
        li.className = "chat-person";
        const name = document.createElement("span");
        name.textContent = p.on === false ? `${p.name} (away)` : p.name;
        const muteBtn = document.createElement("button");
        muteBtn.type = "button";
        muteBtn.className = "chat-mini";
        muteBtn.textContent = muted.has(p.seat) ? "Unmute" : "Mute";
        muteBtn.setAttribute("aria-label", `${muted.has(p.seat) ? "Unmute" : "Mute"} ${p.name}`);
        muteBtn.addEventListener("click", () => {
          if (muted.has(p.seat)) muted.delete(p.seat);
          else muted.add(p.seat);
          paint();
        });
        li.append(name, muteBtn);
        if (canKick()) {
          const kickBtn = document.createElement("button");
          kickBtn.type = "button";
          kickBtn.className = "chat-mini";
          kickBtn.textContent = "Remove";
          kickBtn.setAttribute("aria-label", `Remove ${p.name}`);
          kickBtn.addEventListener("click", () => {
            if (window.confirm(`Remove ${p.name}?`)) kick(p.seat);
          });
          li.append(kickBtn);
        }
        return li;
      }),
    );
    peopleList.hidden = others.length === 0;
  }

  function setOpen(next) {
    open = next && visible();
    if (open) unread = 0;
    paint();
    if (open) {
      // Whatever key is down is let go: the game must not keep moving on a
      // press whose release this panel might take.
      window.dispatchEvent(new Event("blur"));
      input.focus();
      list.scrollTop = list.scrollHeight;
    }
  }

  function push(entry) {
    messages.push(entry);
    if (messages.length > CHAT_KEEP) messages = messages.slice(-CHAT_KEEP);
    if (!entry.self && !entry.system && !muted.has(entry.from) && !open && visible()) unread++;
    paint();
  }

  function submit(raw) {
    if (!enabled()) return false;
    const text = cleanChat(raw);
    if (text === null) {
      say(raw.trim() ? "That message can't be sent." : "");
      return false;
    }
    send(text);
    return true;
  }

  // The game's keys are for the game. Keys typed here stop here, except key
  // up, which the game needs to see so a key held when focus moved is let go.
  for (const type of ["keydown", "keypress"]) root.addEventListener(type, (e) => e.stopPropagation());
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      button.focus();
    }
  });

  quick.replaceChildren(
    ...QUICK_CHAT.map((text) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chat-chip";
      b.textContent = text;
      b.addEventListener("click", () => submit(text));
      return b;
    }),
  );

  input.maxLength = CHAT_MAX;
  input.addEventListener("input", () => {
    const n = [...input.value].length;
    count.textContent = n >= CHAT_MAX - 30 ? `${n}/${CHAT_MAX}` : "";
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (submit(input.value)) {
      input.value = "";
      count.textContent = "";
    }
  });
  button.addEventListener("click", () => setOpen(!open));
  $("chatClose").addEventListener("click", () => {
    setOpen(false);
    button.focus();
  });
  $("chatOff").addEventListener("click", () => {
    document.dispatchEvent(new CustomEvent("chat:turn-off"));
  });
  document.addEventListener("chat:setting", () => {
    if (!enabled()) open = false;
    paint();
  });

  return {
    // A message to show. Dropped when chat is off on this device.
    add({ from, name, text, self }) {
      if (!enabled()) return;
      push({ from, name, text, self: Boolean(self), system: false });
    },
    system(text) {
      if (enabled()) push({ system: true, text });
    },
    slow() {
      say("Slow down a little.");
    },
    // Chat shows only while this device is in a session.
    setActive(on) {
      if (on === active) return;
      active = on;
      if (!active) open = false;
      paint();
    },
    // The session is over: nothing is kept.
    reset() {
      messages = [];
      muted.clear();
      unread = 0;
      open = false;
      active = false;
      input.value = "";
      count.textContent = "";
      say("");
      paint();
    },
    refresh: paint,
  };
}
