# Discord bot (prototype)

Branch `claude/project-thread-5vh6kh`. Owns the name `discord`: `bot/`, `server/features/discord/`, `db/schema/discord.ts`, `tests/discord/`, `scripts/discord/`.

Last updated: 2026-12-01 by the Discord bot thread.

## Status

Step 1 of the plan "Moving play into a Discord bot" (Claude Doc, Nov 22, 2026), approved by Tyton on Dec 1, 2026 for step 1 only: a one-night prototype of blackjack, work and balance in Discord, against a deploy preview. Built and tested locally; up for review as a draft pull request. **Not to be merged or built further until Tyton reports back from the test night.**

## Done

### Casino side (deploy previews only)

- **Signed bot requests** (`server/lib/bot.ts`, `server/lib/http.ts`): the bot signs each request with `BOT_API_SECRET` (HMAC-SHA256 over the method, path, time, member and body hash) and names the Discord member it acts for. `createApi()` verifies it, then runs `user` routes as that member's player, with the same rate limits. `bot` routes take the bot itself. `public` and `admin` routes refuse the bot. Signed requests work only where `usesCopyDatabase(deploy)`: deploy previews, branch deploys and local development, never the live site.
- **Players for members** (`server/features/discord/players.ts`): `users.discord_id` links a member to a player, made on first use with no password and the season's starting chips; a rename in Discord renames the player. If the preview has no season, the first member starts a test season.
- **`/api/discord/*`**: `hello`, `join`, `balance` (what `.bal` shows), and the timing log (`POST` from the bot, `GET` summary for anyone signed in to the preview).
- **`Server-Timing: app;dur=N`** on the bot's responses.
- Migration `20261201031023_discord_init`: `users.discord_id` (unique), `discord_timings`.

### The bot (`bot/`, see `bot/README.md`)

- discord.js 14.28.1 (new dependency), Components V2 messages, three gateway intents, permissions 68608 (View Channel, Send Messages, Read Message History).
- One channel and one role, both settings; everyone else ignored (Tyton's change 1).
- Never deletes a member's message, never asks for Manage Messages; `.bal`, `.work` and hands answer in public and stay (change 2). Its own hints delete themselves.
- Blackjack plays on one message: buttons edit it, a finished hand turns the dealer's cards one picture at a time with the site's pauses (and the slow reveal for big bets), and Deal again posts the next hand under it. A click is answered at once when the casino is quick, or deferred after 1.5 seconds. A click on a hand that moved on (played on the site, or stood while idle) shows on that message how it ended, and `.bj` with a hand already going shows that hand again with its buttons. A typed command the casino is slow to answer shows the bot typing until the reply is in. The bot's status says where to play, and its log says in plain words what to fix when the token, the Message Content switch, the secret or the address is wrong.
- The timing log (change 3): each command and click from Discord making it to Discord stamping the answer, with the parts, deferrals, idle time and the dealer reveal kept apart. Logged by the bot and saved on the preview; `GET /api/discord/timings` sums it up.
- Card emojis drawn from the site's card art (`scripts/discord/card-emojis.ts`), uploaded as the app's own emojis on start.
- `railpack.json` for Railway: Node 24, no build, starts `node bot/main.ts`.

### Tests

- `tests/discord/integration/bot-api.test.ts`, `join-season.test.ts`: signing, joining, the live site refusing, rate limits, the timing summary.
- `tests/discord/integration/bot-handlers.test.ts`: whole hands through a stand-in Discord (`fake-discord.ts`, which holds the bot to Discord's rules for answering a click) against the real API and database: the role and channel gate, the click flow, Deal again, a double click, a stale click, a hand played on the site, a slow casino (typing for a command, a deferred click), work, balance, hints, and the timing log reaching the casino.
- `tests/discord/unit/`: the views (every message also passes discord.js's own component checks), command parsing, the API client, the timing log, settings, sign-in problems and the card emojis.

## Not done

- The full bot (every game, slash commands, the site as companion). Waits for Tyton's report from the test night.
- The test night itself, and the timing report: typical and slowest times, and any slow first command after the database slept. Read `GET /api/discord/timings?since=<start of the night>` on the preview, signed in as `test`.

## Decisions

- The Discord id lives on core `users` (a foundation table) so a member's player is an ordinary player; the timing log is the lane's own table.
- The bot imports the signing code from `server/lib/bot.ts` so both sides share one definition; that file needs no database.
- Button flows edit through the interaction (update, editReply, followUp) rather than channel message edits, which keeps them off the channel's edit rate limit.
- Hands that end at the deal still show the dealer's turn as pictures, so a blackjack reads as one.
- The credits estimate for a full month in Discord was answered in the thread on Dec 1, 2026.

## Open questions

- None blocking. After the test night: whether Discord felt fast enough, and whether to build the full bot.
