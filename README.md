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
