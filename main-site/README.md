# pwa-tetris
Augy Studios PWA sites tetris
Note: The `/api` folder is meant for Vercel serverless functions. Remove if not required.

## Liquid glass

The edge tray, the chat button and panel, the dialogs, and the pause screen and
gesture hint over the board are liquid glass, to `docs/liquid-glass-spec.md` at
the repo root: they bend the page behind them in Chromium, and are frosted with
lit edges elsewhere. The board and the side cards are content, so they stay
plain. `js/glass-page.js`, `js/glass-blobs.js` and `liquid-glass.css` are copied from the spec
unchanged; `js/glass.js` says what is glass here. Graphics Low in Settings
brings back the plain frosted glass.

## Instant replay

When a game ends it plays back on the board by itself (Settings turns this
off), every piece falling, turning and sliding as it was played. Play, pause,
the slider, and a step back or forward a piece at a time, which lands on each
piece where it locked. It plays at 0.5x, 1x, 2x or 4x, remembered in this
browser, as in the word rain game.

## Sharing a replay

Share, in the replay, hands over a link through the device's share sheet
where it has one and the clipboard otherwise.

**Short links**, `/?s=Ab3dE9xQ`, are the usual kind: the packed game below
is saved by `/api/replay/save` in `uwutetris_replays` (migration 002) under
the start of its hash, so any game, however long, is one short link, and
sharing a game twice is one row. Opening one needs the network.

**Long links**, `/?r=gVWNSwrC...`, are the fallback when saving fails, such
as offline. As with the chess game's links, the link is the whole game and
nothing is stored anywhere, so it opens offline once the site has been
visited. The packing, which short links store too:

- each lock is its place in the list of spots the piece could have dropped
  straight to, best first by the autoplay's scoring, so a sound move is a
  small number (a tuck under an overhang is spelt out instead);
- times are kept to 0.1 s up to 5 minutes, then 0.2 s, 0.5 s and 1 s for
  longer games;
- the lot is deflated, so a 10 minute game is about 1,000 characters, and
  the cost per piece falls the longer the game runs.

`LINK_WEIGHTS` in `script.js` is frozen: links already shared rank their
spots with it. A shared replay shows where each piece locked and works out a
path there; the instant replay of your own game shows the moves you made.

## Versus

Per `docs/STUN-p2p-spec.md` (`js/net.js` is its reference module), with the
Cloudflare TURN fallback of `docs/CFTURN-p2p-spec.md`. A guest first tries a
direct path, STUN only, for 15 seconds; the same wifi or a hotspot one device
shares always works that way, but players anywhere can join with the code or
Find a match. If the direct path cannot open, the guest gets
short-lived credentials from `/api/turn` and tries once more, for up to 20
seconds, through a Cloudflare relay ("Trying another route..."), so
different networks usually work too. A tab that needed the relay goes
straight to it when it reconnects. If the relay is unavailable (switched
off, rate limited, offline), pairing behaves exactly as STUN only. The host
never uses the relay itself. PeerJS loads from cdnjs only when somebody
hosts or joins, and is never cached.

To test the relay on purpose, join from the console with
`uwuVersus.join("CODE", { forceRelay: true })`; a relayed guest's status
says "via relay".

**Privacy.** PeerJS's public broker sees both devices' IP addresses while
pairing. When the relay is used, Cloudflare carries the match's traffic,
still DTLS encrypted end to end, and sees both devices' IP addresses and how
much passes, never the content. A relayed guest's IP is hidden from the
other devices; a direct pair shows each its public IP.

**Relay costs and the off switch.** Cloudflare bills relayed data past
1,000 GB a month, about 80 MB per relayed guest-hour. The Vercel Firewall
rate limit on `/api/turn` (30 requests a minute per IP) is the cost guard;
see `api/README.md` and *Emergency stop* in `docs/CFTURN-p2p-spec.md`.

One device hosts and shows a code, a link (`/?join=CODE`) and a QR code; up
to seven others join, **eight players at most**. Each plays their own board
from the host's seed. Clearing 2, 3 or 4 lines sends 1, 2 or 4 rows of
garbage to another player still in, picked at random, after first
cancelling garbage on its way to you; garbage lands when you next lock a
piece without clearing a line. The last one standing wins. The host runs
the match (`js/versus.js`): each guest sends its board to the host 20 times
a second and the host sends every board to every guest, with garbage as a
running total per player so a lost message costs nothing. A guest that
drops keeps its seat and its board while the match is played. While a match
is on, the other boards are recorded on your game's clock, so the instant
replay plays them back beside yours.

Matches are ranked, each board's game on its own. The server cannot tell
garbage a real opponent sent from garbage a log made up, so **a row with
garbage in it scores nothing and counts as no line** (it still counts as
attack). Made-up garbage then only gets in the way, and the server checks a
match's log without knowing the other boards.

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
