# api

Vercel serverless functions for the leaderboards and the versus relay. The
game itself runs in the browser; these record finished games and rank them,
and hand out short-lived TURN credentials.

## Endpoints

All take and return JSON. Game endpoints need `client_key`: a random id the
browser keeps in local storage. A game is only visible to the key that
started it.

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/game/new` | `client_key` | `game_id, started_at` |
| `POST /api/game/finish` | `game_id, client_key, score, lines, level, pieces, log` | `game_id, score, lines, level` |
| `POST /api/leaderboard/submit` | `game_id, name` | `name, rank, best_score, total, games, total_rank` |
| `POST /api/leaderboard/name` | `name` | `name`, cleaned, or a `400` saying why not |
| `GET /api/leaderboard` | `?board=best` (default) or `?board=total` | `board, entries`, cached 30 s |
| `POST /api/replay/save` | `data`, a packed replay | `id`, for the short link `/?s=<id>` |
| `GET /api/replay/load` | `?id=` | `data`, cached at the edge for a year |
| `POST /api/turn` | `{}` | `iceServers, ttl`: Cloudflare TURN credentials for 4 hours |

A short replay link's id is the start of the SHA-256 of its data in base 62,
eight characters, longer only if another game already has those eight. The
data is checked for shape only (`_lib/replays.js`, at most 100,000
characters); the page checks every piece as it plays it back.

Errors are `{ "error": code, "message"? }` with a matching status: `400` bad
input or an out of date copy of the game (`outdated`), `404` no such game,
`409` game already finished or submitted, `410` game or submission expired,
`422` a score the game could not have produced.

## Trust

The browser computes the score, so `finish` treats the numbers as a claim.
With them comes `log`, every lock and hold of the game, and `_lib/replay.js`
plays the game again from it:

- every piece comes out of a fair 7-bag, in order
- every piece locks in empty cells, resting on something
- at most one hold per lock
- drop points per piece stay within two full hard drops
- no 20 locks in a row faster than 6 pieces a second, far past human play
- the log's play time fits in the time since `new`, which only the server knows

In a match against another device the log also has garbage entries,
`["G", rows, hole, t, 0]`, straight after a lock. Nothing here knows the
other board, so garbage cannot be checked: instead a cleared row with
garbage in it scores nothing and counts as no line, and made-up garbage
gains nothing.

The replay's score, lines, level and pieces must equal the claim. `_lib/rules.js`
then checks them against the time since `new` as well. A refused game logs its
reason on the server; the reply only says `implausible`.

A game is finished once. `submit` reads its score from the game row, never
from the request, and a game goes on the board once. Forging a game means
writing something that plays it, at human speed. The replay does not check
a piece could have been steered to where it locked.

A game started offline never gets a `game_id`, so it is played unranked.
Only `/api/turn` is rate limited (below).

## The relay, `/api/turn`

Per `docs/CFTURN-p2p-spec.md`. A versus guest whose direct path failed asks
for Cloudflare Realtime TURN credentials, valid 4 hours, and tries once more
through the relay. It needs no Supabase.

- **Who gets them.** Only pages on this same site (custom domain,
  `.vercel.app`, previews, `vercel dev`), checked by `Origin`, plus any
  origin in `TURN_ALLOWED_ORIGINS`. Anything else gets `403`.
- **Not available** (`CF_TURN_KEY_ID` or `CF_TURN_API_TOKEN` missing, or
  `TURN_DISABLED` set) is `503`; Cloudflare failing is `502`. Either way the
  game quietly stays STUN only.
- **Rate limit.** A Vercel Firewall rule: request path equals `/api/turn`,
  rate limit 30 requests per 60 s keyed by IP, deny with `429`. Set high
  because mobile carriers, schools and offices put many players behind one
  IP. The origin check stops other websites, not scripts; this is what stops
  abuse.
- **Emergency stop.** Fastest: delete or regenerate the TURN key under
  Realtime > TURN Server in Cloudflare (then update both env vars and
  redeploy to turn it back on). Slower: set `TURN_DISABLED=1` and redeploy.
  Credentials already handed out last until their TTL unless the key is
  deleted. Watch usage in Cloudflare's Realtime section: the first 1,000 GB
  a month of relayed data is free, then $0.05 per GB.

## Leaderboards

Two boards over the same submissions, one row per name, names compared
case-insensitively:

| Board | Entries | Ranked by |
|---|---|---|
| `best` | `{ rank, name, score, lines }` | the name's single best game; ties to whoever got it first |
| `total` | `{ rank, name, total, games }` | every submitted game added up; ties to fewer games, then whoever got there first |

A game must be submitted within an hour of finishing, with a score above 0.

## Files

| Path | What it does |
|---|---|
| `game/*.js`, `leaderboard/*.js` | The endpoints. |
| `_lib/rules.js` | Scoring limits and the plausibility checks. |
| `_lib/replay.js` | Replays a finished game's log; its pieces and scoring mirror `/script.js`. |
| `replay/*.js`, `_lib/replays.js` | Short replay links: saving and loading a packed game. |
| `turn.js` | Cloudflare TURN credentials for the versus relay. |
| `_lib/http.js` | Input checks and error replies. |
| `_lib/names.js` | Leaderboard name cleaning and the word filter, shared with mrtguess. |
| `_lib/supabase.js` | Supabase REST with the service role key. |

Vercel does not route files under `_lib/`. The SQL is in `/migrations`.
