# Discord bot

Branch `claude/project-thread-5vh6kh`. Owns the name `discord`: `bot/`, `server/features/discord/`, `db/schema/discord.ts`, `tests/discord/`, `scripts/discord/`, `netlify/functions/discord-api.ts` and `shared/features/discord.ts`.

Last updated: 2026-12-01 by the Discord bot thread.

## Status

Step 1 of the plan "Moving play into a Discord bot" (Claude Doc, Nov 22, 2026). Tyton approved a one-night prototype of blackjack, work and balance on Dec 1, 2026, then the whole bot the same night ("Just go ahead and start working on the bot"), under the same rules: one channel, one role, no deleting members' messages and no Manage Messages, timing logs, and never production. Every game and money command the site has now plays in the channel, against PR #23's deploy preview. **PR #23 stays open until after the test night: closing it deletes the preview's database.**

## Done

### Casino side (deploy previews only)

- **Signed bot requests** (`server/lib/bot.ts`, `server/lib/http.ts`): the bot signs each request with `BOT_API_SECRET` (HMAC-SHA256 over the method, path, time, member and body hash) and names the Discord member it acts for. `createApi()` verifies it, then runs `user` routes as that member's player, with the same rate limits. `bot` routes take the bot itself. `public` and `admin` routes refuse the bot. Signed requests work only where `usesCopyDatabase(deploy)`: deploy previews, branch deploys and local development, never the live site.
- **Players for members** (`server/features/discord/players.ts`): `users.discord_id` links a member to a player, made on first use with no password and the season's starting chips; a rename in Discord renames the player. If the preview has no season, the first member starts a test season.
- **`/api/discord/*`**: `hello`, `join`, `balance` (what `.bal` shows), and the timing log (`POST` from the bot, `GET` summary for anyone signed in to the preview).
- **`Server-Timing: app;dur=N`** on the bot's responses.
- Migration `20261201031023_discord_init`: `users.discord_id` (unique), `discord_timings`.

### The bot (`bot/`, see `bot/README.md`)

- discord.js 14.28.1 (new dependency), Components V2 messages, four gateway intents (only Message Content is privileged), permissions 68608 (View Channel, Send Messages, Read Message History).
- One channel and one role, both settings; everyone else ignored (Tyton's change 1).
- Never deletes a member's message, never asks for Manage Messages; `.bal`, `.work` and hands answer in public and stay (change 2). Its own hints delete themselves.
- Blackjack plays on one message: buttons edit it, a finished hand turns the dealer's cards one picture at a time with the site's pauses (and the slow reveal for big bets), and Deal again posts the next hand under it. A click is answered at once when the casino is quick, or deferred after 1.5 seconds. A click on a hand that moved on (played on the site, or stood while idle) shows on that message how it ended, and `.bj` with a hand already going shows that hand again with its buttons. A typed command the casino is slow to answer shows the bot typing until the reply is in. The bot's status says where to play, and its log says in plain words what to fix when the token, the Message Content switch, the secret or the address is wrong.
- The timing log (change 3): each command and click from Discord making it to Discord stamping the answer, with the parts, deferrals, idle time and the dealer reveal kept apart. Logged by the bot and saved on the preview; `GET /api/discord/timings` sums it up.
- Card emojis drawn from the site's card art (`scripts/discord/card-emojis.ts`), uploaded as the app's own emojis on start.
- `railpack.json` for Railway: Node 24, no build, starts `node bot/main.ts`.

### Speed (overnight, Dec 1, 2026)

Measured on the preview, then fixed in this lane (`bot/README.md`, Speed):

- **Cold starts, 4.5 s to 1.3 s.** Netlify packages every v2 function with nft, which copies each module it imports: 511 files in the Discord function's zip, read one by one when an instance starts (`node_bundler = "esbuild"` in `netlify.toml` does not apply to v2 functions). `scripts/discord/bundle-function.ts` runs as npm's `postbuild` and, on Netlify's own build only, bundles the Discord function with esbuild into `netlify/functions/discord-api.mjs` with `nodeBundler: 'none'`, then deletes the `.ts` in the build's checkout. Its zip holds 5 files. A failed bundle leaves the `.ts` for Netlify to package as before. Another instance starting under load: 3.6 s to 0.5 s.
- **One function for the bot.** The games' own routes the bot plays are served under `/api/discord/` too (`botPlayRoutes`: blackjack's deal, move and room, the economy's work), unchanged, so one warm function answers every call the bot makes.
- **Connections kept open.** A call more than 4 s after the last paid a new TCP and TLS handshake (about 0.4 s from the test container; a static file fetched every 2 s took it away, so it was the client's connection, not the function or the database). The bot's client keeps connections 25 s; the preview kept quiet ones 28 s and closed them by 32 s.
- **Warm-up while typing.** The function goes cold after about a quarter of an hour. A member with the role typing after a quiet minute makes the bot request `/api/discord/warm`, a path the function does not serve: it starts and answers 404 before anything reads the database. The database is never woken early.
- **Kept warm between games.** A click has no typing to start the function early, so from 5 quiet minutes after the bot's last call until an hour after it, the bot requests the same warm-up path every 5 minutes (at most 11 requests after each game, none touching the database). After an hour without a call it stops, and the function may go cold.
- **Deal again** deals while Discord takes the old hand's button away; typing shows if the casino is slow; if Discord gave up on the click, the dealt hand still goes up as a reply. The dealer's pictures are paced from each send, so Discord's edit time comes out of the pause.
- **The reveal keeps its secret.** While the dealer's cards turn, the footer shows the balance as the bet left it; a win's payout shows only with the result. A big bet's hole card turns slowly only while a hand still waits on it, as on the site, so a bust is not held for 1.3 s.

### The whole bot (overnight, Dec 1, 2026)

Every command in `bot/README.md`, In the channel. Each feature is its own file in `bot/` on a shared kit (`bot/kit.ts`); `bot/handlers.ts` only gates and routes.

- **Roulette** (`roulette.ts`): one card a round, updated with every bet; quick-bet buttons open a small form (Discord modals); the bot keeps the round's clock and asks the casino to draw at the close, in the name of the round's latest bettor, then the ball rolls on the card and the results show, winners first. The casino settles a round left behind on its next request, so a restart never strands one. A card far up the channel goes up again under the next bet.
- **Coin flip** (`coinflip.ts`): the coin goes up before the casino answers; buttons flip again at the same bet; a tally of the message's flips.
- **Income, collect, the vault** (`economy.ts`, `heist.ts`): posted for everyone, as on the site, with cooldowns counted down live by Discord's own timestamps.
- **Steals** (`heist.ts`): `.rob @player`, and `.rob` alone lists targets with what a steal would take, using the site's own `checkTarget`, with a Rob button each.
- **The shop** (`shop.ts`): private to its member (shield charges are secret, spec: Steal, shields and vault), so `.shop` posts a door and the shop opens as an ephemeral message.
- **Standings** (`standings.ts`, `players.ts`): `.bal` for anyone by mention or name, `.lb` with medals and the member's place.
- **News and drops** (`news.ts`, `server/features/discord/news.ts`): after a call the casino answered, at most once a minute, the bot asks for the site's news of the last 15 minutes and posts it; a chat drop is a card with a Grab button. The first ask returns only open drops, so a restart reposts nothing.
- **Settings from the casino** (`GET /api/discord/hello`, refreshed every 10 minutes after a call): command words and prefix, the minimum bet, the second income command's name, and the steal, shield and rank numbers.
- **Emojis** (`emojis.ts`): 3 coin faces and 37 roulette balls drawn by `scripts/discord/game-emojis.ts` from the site's coin flip and roulette colors and icons (`bot/assets/coins`, `bot/assets/pockets`), the wheel at rest for roulette's heading and two fanned cards for blackjack's (`bot/assets/marks`), and two looping GIFs that move (`bot/assets/motion`): the coin turning over in the air and the ball running round the site's small wheel. All 97 are uploaded with the 53 cards as the app's own emojis; text stands in until they are up, and a moving one Discord refused shows as its still picture.
- **Casino routes for the bot:** the games' own routes the bot plays are served under `/api/discord/<lane>/...` (18 of them, `BOT_PLAYS`), plus `GET /api/discord/players` (the leaderboard with Discord ids), `GET /api/discord/shop` (wallet, rank and shields in one call) and `GET /api/discord/news`. Season moments (advancing the season, rank unlocks, landing a drop) ride on these requests as they do on the site's.
- **Smaller things:** concurrent first commands from one member share one join; button labels and long lists are capped to Discord's limits; names are escaped everywhere; a rush of roulette bets becomes one edit of the card instead of one each (Discord limits edits in a channel); a roulette card survives a restart of the bot.

### Second pass (overnight, Dec 1, 2026)

Asked for by the coordinator while Tyton was away: looks on phone and desktop, races, speed and database time, error messages, tests.

- **Looks.** Every card drawn at phone (390 px) and desktop (900 px) width in a stand-in for Discord's dark theme, with the real emojis, and read through: blackjack in play, split and won, the coin in the air, won and out of chips, roulette betting, rolling and drawn, each income result, the vault, the steal list, a steal and a caught steal, the shop's door and the shop, `.bal`, `.lb`, help, a drop open and emptied, and the site's news. Nothing was cut or crowded at either width.
- **Motion.** The coin turns over while it is in the air (16 frames, about two turns a second) and the ball runs round the wheel while a spin is drawn (24 frames, the turret turning the other way), instead of two still pictures. Members who turned off animated emojis in Discord see the first frame, which shows the coin mid-turn. Roulette's heading has the same wheel at rest instead of the fairground wheel 🎡.
- **Races.** A second press of Buy or Rob by the same member on the same card, while the first is still being answered, is let go (`oneAtATime` in `kit.ts`): one shield and one steal, not two. Two members grabbing a drop at the same moment are both counted, from the casino's own list of who has a share. Blackjack moves, Deal again and the coin flip already took one press at a time; each now has a test that fails without its guard.
- **Words.** The casino's refusals and news are written for the site, so in Discord "in the Shop" becomes "with .shop", the "reload the page" advice goes, and the rate limit's "1 seconds" reads "1 second". The site's bare result lines in the news ("Carol won 900 on Blackjack, 3x the bet") end as sentences.
- **Speed and database time.** Reviewed again, nothing to change: every call that reaches the database comes from a member's command or click, news and settings ride on those calls, the timing batch went 10 seconds after the first sample (a minute since the third pass), and the moving emojis are Discord's own pictures, so they cost the casino nothing.

### Third pass (Dec 1, 2026, morning)

Asked for by the coordinator while Tyton was away: a new member's first run, help and onboarding, one look across every card, accessibility, load and soak tests with ten players, and fewer database calls.

- **Welcome.** The first time the casino takes a member in, on any command or click, the channel gets a welcome, once, before that command's answer: their starting chips, where to start (`.bj 100`, `.cf 50 heads`, `.work` when they run low) and **How to play**, which shows `.help` to whoever presses it, only them. It comes from the join itself (`CallSink.joined`), so two first commands at once still bring one welcome.
- **Help.** Four groups (games, earning, steals and the vault, standings), one command to a line, each led by its card's mark and set as it is typed, short enough to fit a phone's width; where to start at the top, and the finer points at the foot: bet words, several roulette bets at once, naming a player, one vault move a day. Drawn at 390 px and 900 px.
- **One look.** Every card's heading leads with its mark: the game's own emoji for blackjack (a new picture, two cards fanned), roulette (the wheel) and the coin flip (the coin's heads), and one icon each for everything else, from one list (`ICONS` in `bot/ui.ts`). Each color means one thing: gold for chips in (and a drop's offer and the leaderboard's trophy, as on the site), red only for a loss, violet for in play, blue for information, grey for closed or nothing changed.
- **Accessibility.** No result is carried by color alone: every win and loss says so in words. Every emoji is now named in words (`ace_of_spades`, `red_17`, `coin_flipping`), because Discord shows the name when an emoji is pointed at or held and a screen reader reads it out; the bot deletes the old lettered names (`c1_As`) and uploads the new ones on start. `look.test.ts` holds every card to it: a mark first, only the palette's colors, red only on a loss, gold only on a win, a drop or the leaderboard, and a win or loss said in words.
- **Soak.** `soak.test.ts`: ten members play every command and button at the same time, wave after wave, through the stand-in Discord against the real API and database. Each wave, each member deals and stands a hand, flips twice, bets on the one shared roulette round, works, hustles, commits a crime, collects, moves chips in or out of the vault, robs their partner while the partner robs them back, checks both balances and the leaderboard, opens the shop and buys a shield, and reads `.help`. After it: every wallet equals its ledger, none went below zero, every command and click was answered, none failed or hit a rate limit, each round kept one card, each member was welcomed once. Three waves run in CI. Forty waves locally: 5,600 commands and 1,190 clicks in 21 s, nothing failed. In the function, roulette bets took 0.11 s typically and 0.21 s at p90 (ten bets lock the same round at once); everything else 0.07 s or less at p90.
- **Fewer calls**, from the soak's count of calls per wave of ten members:
  - A steal on a player the bot heard of in the last five minutes, and a **Rob** button, ask the casino once instead of twice: player lists 30 a wave to 20 (`.lb` and `.bal @player` still ask, for fresh places and balances).
  - The timing log goes a minute after its first sample, or at once at a hundred, and one batch at a time: samples that come in while a batch is on its way wait for the next instead of going in a call of their own. 7 calls a wave to 1.5, the fewest a hundred to a call allows.
  - A roulette card buried by chat goes up again at most once every 6 seconds (`REPOST_EVERY_MS`): 321 reposts in 40 waves to none, each one a delete and a send in Discord.
- **Queries per call, measured.** `hello` 3, `balance` 3, `players` 4, `news` 12 (it lands the season's scheduled moments, as the site's requests do), `shop` 23, of which about 18 are the economy lane's `economyState`. A ranks-only helper from the economy lane would take the shop to about 8; not done here, as it would copy the economy's rules into this lane. A first `join` is 14. The games' own routes belong to their lanes.

### Tests

- `tests/discord/integration/bot-api.test.ts`, `join-season.test.ts`: signing, joining, the live site refusing, rate limits, the timing summary.
- `tests/discord/integration/bot-handlers.test.ts`: whole hands through a stand-in Discord (`fake-discord.ts`, which holds the bot to Discord's rules for answering a click) against the real API and database: the role and channel gate, the click flow, Deal again, a double click, a stale click, a hand played on the site, a slow casino (typing for a command, a deferred click), work, balance, hints, and the timing log reaching the casino.
- `tests/discord/integration/bot-features.test.ts`: every other command, button and form through the stand-in Discord against the real API and database: income and cooldowns, collect, the vault, steals by list, button and mention, the shop's door and purchases, `.bal` and `.lb`, coin flips, a roulette round from first bet to drawn card, a rush of bets in one edit, a roulette card picked back up after a restart, help, drops grabbed to the last share and by two members at once, site news posted once, news asked at most once a minute, a renamed command, and a double click on Buy, Rob and a coin's button doing it once.
- `tests/discord/unit/`: the views (every card passes discord.js's own component checks and Discord's limits for one message, `features.test.ts`), the casino's words in Discord, command parsing, the API client (and its connections staying open), the timing log, settings, sign-in problems, the emojis (each picture's size and format, the moving ones written with Discord's `a:`, and what stands in when one is refused), and the warm-up never asking for the database.
- `tests/discord/integration/soak.test.ts`: ten members at once (Third pass). `SOAK_WAVES=40 npx vitest run tests/discord/integration/soak.test.ts --silent=false` runs a longer soak and prints each command's p50, p90 and slowest time and the calls a wave makes.
- `tests/discord/unit/look.test.ts`: every card the bot posts, checked for its mark, its colors and a win or loss said in words.
- `tests/discord/integration/bundle.test.ts`: bundles the function as Netlify gets it, checks it imports only Node's own modules and keeps its config with `nodeBundler: 'none'`, and plays a hand through it against the real database.

## Not done

- The test night itself, and the timing report: typical and slowest times, and any slow first command after the database slept. Read `GET /api/discord/timings?since=<start of the night>` on the preview, signed in as `test`.
- Slash commands, and signing in to the site with Discord (a member's player has no password). Both wait for Tyton's report from the test night.
- Live news without a command: the bot does not hold an Ably connection, so news reaches the channel only after someone plays. An Ably subscription would post it at once without waking the database; it is a small addition if Tyton wants it.
- Crash, mines, plinko, slots, Russian roulette and the race: the casino has no such games yet, so the bot says they are not open.

## Decisions

- The Discord id lives on core `users` (a foundation table) so a member's player is an ordinary player; the timing log is the lane's own table.
- The bot imports the signing code from `server/lib/bot.ts` so both sides share one definition; that file needs no database.
- Button flows edit through the interaction (update, editReply, followUp) rather than channel message edits, which keeps them off the channel's edit rate limit.
- Hands that end at the deal still show the dealer's turn as pictures, so a blackjack reads as one.
- The credits estimate for a full month in Discord was answered in the thread on Dec 1, 2026.
- Two dependencies listed that were already installed at the same versions: `esbuild` 0.28.1 (dev, through Vite and tsx) for the bundle, and `undici` 6.29.1 (through discord.js) for the bot's keep-alive connections. `package.json` also gains the `postbuild` script.
- The bundle runs only when `NETLIFY=true` and `NETLIFY_LOCAL` is unset, so local builds, CI and `npm run dev` never touch `netlify/functions/`. If the `postbuild` is ever removed while Netlify keeps an old checkout, clear the build cache once so no stale `discord-api.mjs` is left beside the `.ts`.
- The warm-up uses a 404 rather than a new endpoint, so every endpoint still requires a session and a rate limit (rule 10); a test holds it to never asking for the database.
- No early database wake on typing: it would cost about 5 awake minutes each time someone typed without playing.
- The whole bot (Dec 1, 2026, overnight, while Tyton was away and asked for no questions):
  - The shop is shown only to its member, because shield charges are secret on the site too.
  - Roulette's quick bets ask the amount in a Discord form rather than fixed amounts, so a bet is never one the member did not choose.
  - News is asked for after calls rather than pushed, so the database never wakes for it and no scheduled job runs; the cost is that a quiet channel hears nothing until someone plays.
  - The steal list uses the site's own `checkTarget` with the casino's numbers, so it never offers a steal the casino would refuse.
  - No reactions anywhere: the bot has no Add Reactions permission, and the permissions stay at 68608.
  - The bot never changes settings: `.admin` points to the site's admin panel.

### For the foundation (not done here)

- Every other function cold-starts in about 4.5 s for the same nft reason. Bundling them the same way (one esbuild file per function with `nodeBundler: 'none'`) would take each to about 1.3 s. That is shared build setup, so it is the foundation lane's call.
- `tests/foundation/integration/test-accounts.test.ts`, "a test season stops where the next scheduled season begins", fails whenever CI runs in the hour after the daily reset (10:00 to 11:00 UTC): it ends the test season an hour back, which is before the season's start at the reset, so `seasons_window_check` refuses it. `ends_at = greatest(starts_at + interval '1 second', now() - interval '1 hour')` fixes it. PR #23's CI failed on it once (Dec 1, 10:13 UTC).
- The rate limit's message says "Try again in 1 seconds" when the wait is one second (`server/lib/http.ts`, `checkHits`). The bot fixes the words in Discord; the site still shows them.

## Open questions

- None blocking. After the test night: whether Discord felt fast enough, whether to push news live through Ably, and whether to add slash commands and Discord sign-in on the site.
