# Tetris Game

A free, installable Tetris PWA by **UwU Apps** (Augy Studios). Play on your
phone or computer with touch or keyboard controls, climb the online
leaderboards, share replays, and battle up to seven friends in peer to peer
versus. Works offline once visited.

**Play it:** [tetris.uwuapps.org](https://tetris.uwuapps.org/)

## Features

- **Classic play** with hold, a ghost piece, a fair 7-bag and touch controls
- **Leaderboards** for best score and total points, with every submitted game
  replayed and checked on the server
- **Instant replay** of each finished game, at 0.5x to 4x, a piece at a time
- **Shareable replays** as short links (`/?s=…`), or long self-contained links
  (`/?r=…`) that open offline
- **Versus** for up to 8 players over WebRTC (PeerJS), joined by code, link or
  QR code, with a Cloudflare TURN relay fallback when a direct path fails
- **Installable PWA** with a service worker, offline play and an update bar
- **Light, dark and time-based themes**, full screen and an edge button tray

## Controls

| Key | Action |
| --- | --- |
| `←` `→` | Move |
| `↓` | Soft drop |
| `Space` | Hard drop |
| `↑` or `X` | Rotate right |
| `Z` | Rotate left |
| `C` or `Shift` | Hold |
| `P` or `Esc` | Pause |
| `R` | Restart |
| `F` | Full screen |

## Project layout

```
.
├── main-site/      The site and its API, deployed to Vercel (root directory)
│   ├── index.html  The page
│   ├── script.js   Game engine, replays and link packing
│   ├── js/         Modules: versus, networking, leaderboard, theme, settings…
│   ├── api/        Vercel serverless functions (leaderboard, replays, TURN)
│   └── sw.js       Service worker
├── migrations/     Supabase SQL, run once each in number order
└── docs/           Specs: P2P (STUN and Cloudflare TURN), theme, tray, update bar
```

More detail lives next to the code:

- [`main-site/README.md`](main-site/README.md): replays, link format and versus
- [`main-site/api/README.md`](main-site/api/README.md): endpoints and how games
  are verified
- [`migrations/README.md`](migrations/README.md): database setup

## Running locally

The game is a static site, so any static server works for playing offline:

```sh
cd main-site
npx serve .
```

For the leaderboards, replay links and the versus relay, use the Vercel CLI so
the functions in `api/` run too:

```sh
cd main-site
cp .env.example .env   # then fill in the values
npx vercel dev
```

## Deployment

1. **Database:** in the Supabase SQL editor, run each file in `migrations/`
   once, in number order.
2. **Vercel:** create a project with `main-site` as its root directory.
3. **Environment variables:** set these in Project Settings (see
   [`.env.example`](main-site/.env.example) for details):

   | Variable | Purpose |
   | --- | --- |
   | `SUPABASE_URL` | Supabase project URL |
   | `SUPABASE_SERVICE_KEY` | Service role key, used only by `api/` |
   | `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN` | Cloudflare TURN relay for versus (optional) |
   | `TURN_ALLOWED_ORIGINS` | Extra origins allowed to use `/api/turn` (optional) |
   | `TURN_DISABLED` | Any value turns the relay off (optional) |

   Without the Cloudflare keys, versus stays STUN only.
4. **Rate limit:** add a Vercel Firewall rate limit on `/api/turn` (30
   requests a minute per IP) to cap relay costs.

## Contributing

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) before taking part.

## License

[MIT](LICENSE) © 2026 Augy Studios

## Online matches

"Find a match" in the versus window pairs strangers who are searching at the
same time, then plays over the usual pairing (STUN, with the Cloudflare relay
fallback). The searcher picks the match size, 2 to 8, and only players who
picked the same size are matched. `POST /api/match` (`main-site/api/match.js`)
is polled about every two seconds from `js/matchmaking.js`; the queue lives in
the shared `uwugames_matchmaking` table.

Players of like skill match first: skill is this browser's percentile (0 to 1)
among the leaderboard's best scores, worked out on the server from the games
its own `client_key` put on the leaderboard (`api/_lib/skill.js`). No ranked
games means unrated, counted as 0.5. The window starts at 0.1 either side and
widens until, after 30 seconds, anyone matches. The longest waiting player
hosts. The others join that code, and see the host's options. The host starts
once the match is full, or after 30 seconds with at least two there. Online
matches are ranked like any other versus match.

A reload does not lose an online match. This tab remembers it in
`sessionStorage` (`js/onlinematch.js`, 15 minutes from the last time the tab was
in it) and brings it back as an ordinary party: the host reopens the same code
(its personal host code is left alone) with a note in the lobby, and starts by
hand; guests rejoin the same code, retrying for 20 seconds while the host is
reloading too. A reload never starts a new search. A match being played is not
restored; the reload lands in the lobby.

Migrations: `003_uwugames_matchmaking.sql` (shared, already applied) and
`004_uwutetris_match_skill.sql` (skill; without it everyone is unrated).

Manual Vercel Firewall rule: `/api/match`, keyed by IP, 120 requests per
60 seconds, Deny.

## Live chat

Versus has live chat for the host, its guests and online matches, in the lobby
and during play. Text goes peer to peer over the game's own connection and is
relayed by the host: it is never sent to or stored on a server, and it is gone
when the session ends. Messages are up to 140 characters and run through the
GFTV word filter (`js/chat-core.js`, the same lists as links.gftv.asia), with
one-tap quick reactions. The host cleans and rate limits (3 messages in 5
seconds per player) what it relays, so a modified client cannot skip the filter.
Each player can mute another (on this device only, for the session) and turn
chat off in Settings or from the panel (no panel, nothing sent, incoming chat
dropped; a host with chat off still relays for the others). The host can remove
a player from the versus window or the chat panel: that device cannot rejoin the
session. Keys typed in the chat box never reach the game.

Kicks also use a hidden random per-browser id (`js/player-id.js`), so a reload
doesn't get round them; the id isn't the leaderboard key and never leaves the
game connection.
