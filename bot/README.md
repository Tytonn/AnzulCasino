# The Discord bot (prototype)

A one-night prototype (Tyton, Dec 1, 2026): blackjack, work and balance in one Discord channel, played against a deploy preview's casino. The site stays the companion. The full bot waits until Tyton reports back from the test night.

The bot decides nothing. It is one more client of the casino's API: every chip, card and cooldown is decided by the deploy preview's functions, exactly as for a player on the site. The bot reads commands and clicks, calls the API for the member, and draws the answer.

## In the channel

| Typed | What happens |
| --- | --- |
| `.bj 100` (or `.blackjack`; bets can be `half`, `all`, `2.5k`) | Deals a hand as a reply, with Hit, Stand, Double and Split buttons. Each click edits the same message. A finished hand turns the dealer's cards one picture at a time, then shows the result and **Deal again**, which posts the next hand under it |
| `.work` (or `.w`) | Pays a few chips, retold about the member ("**Tyton** parked cars for the high rollers. **+4**"), with when work is ready again |
| `.bal` (or `.balance`) | The member's chips, vault, rank, place and the season's end |
| `.help` | The commands |

- The bot answers only in one channel, and only members with one role. Everyone else is ignored, and their clicks do nothing.
- Typed commands are never deleted, and the bot never asks for Manage Messages. Hands, work and balance replies stay. Hints (a typo, a missing bet, a cooldown, a refusal) delete themselves after 20 seconds; `.help` after a minute. A click on someone else's hand answers only the member who clicked. A click on a hand that moved on (played on the site, or stood by the table while idle) shows on the message how it ended; a hand long over answers only the member who clicked.
- Nobody is pinged, not even by a reply.
- When the casino is slow to answer a typed command or a **Deal again** (a database waking up), the bot shows it is typing until the answer is in: after a second, or at once after five quiet minutes. A slow click shows Discord's own loading state.
- The bot's status, under its name in the member list, says where to play: `.bj 100 in #casino`.
- A member's first command makes their player on the preview, with the season's starting chips and no password (they cannot sign in to the site with it). If the preview has no season yet, the first command starts a test season, like the test accounts do.

## Settings

The bot reads five environment variables. On Railway they go in the service's **Variables** tab. The token and the secret are passwords: they live only there and in Netlify, never in the repo and never in chat.

| Name | What |
| --- | --- |
| `DISCORD_TOKEN` | The bot's token, from the Discord developer portal (Bot > Reset Token) |
| `BOT_API_SECRET` | A random secret of 32 characters or more. The same value goes in Netlify for **deploy previews** |
| `CASINO_URL` | The deploy preview's address, such as `https://deploy-preview-23--playanzul.netlify.app`, with nothing after it |
| `DISCORD_CHANNEL_ID` | The one channel the bot plays in (Developer Mode on, right-click the channel, Copy Channel ID) |
| `DISCORD_ROLE_ID` | The role a member needs (Server Settings > Roles, right-click the role, Copy Role ID) |

If one is missing or looks wrong, the bot says which in its log and stops.

## Discord

- **Gateway intents:** Guilds, Guild Messages, Guild Message Typing and **Message Content**. Only Message Content is switched on in the developer portal (Bot > Privileged Gateway Intents); a small private bot like this one needs no approval for it. Guild Message Typing tells the bot a member is typing, so it can start the casino's function before the command arrives (see Speed).
- **Permissions:** View Channel, Send Messages and Read Message History in the bot's channel, and nothing else: `68608`. The invite link is `https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot&permissions=68608`.
- **Public Bot** off, so only Tyton can add it to a server.
- **Card emojis** are the app's own emojis (an app may own 2,000; they need no Use External Emojis permission). On start the bot uploads whichever of the 53 pictures in `assets/cards/` are missing, once per app. Until they are there, cards show as text, such as `A♠`.

## Running it

**On Railway.** `railpack.json` at the repo root tells Railway's builder what to do: Node 24, no build (Node runs the TypeScript as it is), and `node bot/main.ts` to start, so Railway's stop signal reaches the bot and it saves its last timings before it goes. The bot only makes outgoing connections, so it needs no domain or port. Its log shows, on start:

```
[bot] starting at 956e682.
[casino] connected to https://deploy-preview-23--playanzul.netlify.app (deploy-preview): Test season, ending ...
[discord] signed in as Anzul Casino#1234.
[discord] playing in #casino for members with @Players (5 cached).
[cards] 53 of 53 card emojis ready, 53 uploaded now.
```

When something is set up wrong, the log says what to fix, in the same words as the setting or the portal:

| The log says | Fix |
| --- | --- |
| `The bot is not set up yet:` and a list | The Variables it names, on Railway |
| `refused the bot: This deploy has no BOT_API_SECRET ...` | Add `BOT_API_SECRET` in Netlify for deploy previews, then redeploy the preview |
| `refused the bot: ... does not match` | The two `BOT_API_SECRET` values differ: paste the same one in both |
| `did not answer` | `CASINO_URL`, or the preview is still building |
| `Discord refused the token` | Bot > Reset Token, and paste the new one into `DISCORD_TOKEN` |
| `Discord refused the Message Content intent` | Bot > Privileged Gateway Intents > Message Content, save, restart |
| `cannot see channel` or `no role` | `DISCORD_CHANNEL_ID` or `DISCORD_ROLE_ID`, and that the bot is in the server |

The bot stops when Discord refuses it, and Railway starts it again; once the setting is fixed, the next start signs in.

**Locally**, against `npm run dev`: put the five settings in `.env` (with `CASINO_URL=http://localhost:8888` and the same `BOT_API_SECRET` the dev server reads), then `npm run bot`. Use a second Discord application for this, never the test night's.

## Speed

Measured on the preview (Dec 1, 2026), and what the bot does about each:

| What | Before | Now |
| --- | --- | --- |
| A function starting cold (after about a quarter of an hour without calls) | 4.5 s: Netlify copies each module a function imports into its zip, 511 files here | 1.3 s: the Discord function ships as one bundled file on Netlify (`scripts/discord/bundle-function.ts`, run after `npm run build`) |
| Another instance starting while one is busy | 3.6 s | 0.5 s |
| A call more than 4 s after the last one | 0.4 s more: Node's fetch had closed the connection, and a new one needs a handshake | Connections stay open 25 s (`KEEP_ALIVE_MS` in `casino.ts`) |
| The first command after a quiet spell | Function start, database wake (about 1 s) and the command | When a member with the role starts typing after a quiet minute, the bot starts the function (`/api/discord/warm`, which never touches the database), so the command waits only for the database |
| A click after a long pause (no typing to start the function) | Function start (1.3 s), database wake and the move | Between games the bot keeps the function warm: from 5 quiet minutes after its last call until an hour after it, it requests the warm-up path every 5 minutes. After an hour without a call it stops |

- Every call the bot makes goes to the Discord function: the games' own routes are served under `/api/discord/` too (`/api/discord/blackjack/deal` is blackjack's deal, with the same rules, limits and idempotency), so one warm function answers a whole night instead of three that each start cold.
- **Deal again** asks the casino for the next hand while Discord takes the old hand's button away, instead of one after the other.
- The dealer's pictures keep their pace however slow Discord is: each is due its pause after the one before it was sent, so Discord's time comes out of the pause. While they turn, the balance under the table is as the bet left it, so a win shows only with the result.
- A warm call takes about 0.1 s in the function. The database sleeps after 5 minutes without a query, and nothing the bot does wakes it except a member's own command (and the bot's start-up check).

## Signed requests

The bot signs each request with `BOT_API_SECRET` and names the Discord member it acts for (`server/lib/bot.ts`). The casino checks the signature, the clock (within a minute) and the member, then plays as that member's player with the same rate limits as the site. Signed requests work only where the database is a copy: deploy previews, branch deploys and local development. The live site refuses them all, so a leaked secret cannot touch real chips.

A chip-moving request carries an idempotency key made from the Discord message or click (`dc-<id>`), so a request the network dropped is sent once more and still happens once.

## The timing log

Tyton asked how long each command and click takes, from Discord to the finished edit (Dec 1, 2026). For each one the bot records, on Discord's own clock:

- **total:** from Discord making the message or the click to Discord stamping the reply or edit that answers it
- **where it went:** Discord to the bot, the bot's calls to the casino, and the time inside the functions (`Server-Timing`)
- **deferred:** a click the casino took more than 1.5 seconds to answer, so the bot told Discord to wait
- **idle:** seconds since the bot's previous call. After 5 idle minutes the database may have been asleep, so the first command after a pause shows what a cold start costs
- **reveal:** a finished hand's dealer reveal, paced on purpose, kept apart from the total

Each line goes to the bot's log (`[timing] command bj ok · 812 ms (...)`) and, in batches, to the preview's database. The summary is at `GET /api/discord/timings` on the preview (open it in a browser signed in as `test`; `?since=2026-12-05T01:00:00Z` limits it to the night): typical (p50), p90 and slowest times overall, warm, by command and button, every cold first command, the ten slowest, and the refusals.

## Files

| File | What |
| --- | --- |
| `main.ts` | Starts the bot: settings, checks, Discord events, shutdown |
| `handlers.ts` | Commands and clicks: the channel and role gate, the hand's pictures, deferring a slow click |
| `views.ts` | What the bot posts, as Components V2 messages |
| `commands.ts` | Reading `.bj 100` and suggesting a fix for a typo |
| `casino.ts` | The signed API client: joins new members, retries once, times each call, keeps connections open and warms the function |
| `timing.ts` | The timing log |
| `cards.ts`, `assets/cards/` | The card emojis, drawn by `scripts/discord/card-emojis.ts` from the site's card art |
| `config.ts` | The settings |

The casino's side is `server/features/discord/`, `server/lib/bot.ts` and `netlify/functions/discord-api.ts`, bundled on Netlify by `scripts/discord/bundle-function.ts`. Tests are in `tests/discord/`; `bot-handlers.test.ts` plays whole hands through a stand-in Discord against the real API and database, and `bundle.test.ts` plays one through the bundled function.
