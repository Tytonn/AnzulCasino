# The Discord bot

Every game and money command the casino has, in one Discord channel, played against a deploy preview's casino. Tyton approved a one-night prototype on Dec 1, 2026 (blackjack, work and balance), then the whole bot the same night, on the same terms: one channel, one role, no deleting members' messages, timing logs, and never production. The site stays the companion.

The bot decides nothing. It is one more client of the casino's API: every chip, card, number and cooldown is decided by the deploy preview's functions, exactly as for a player on the site. The bot reads commands and clicks, calls the API for the member, and draws the answer.

## In the channel

Bets can be `50`, `2.5k`, `half` or `all`, from the casino's minimum bet.

| Typed | What happens |
| --- | --- |
| `.bj 100` (or `.blackjack`) | Deals a hand as a reply, with Hit, Stand, Double and Split buttons. Each click edits the same message. A finished hand turns the dealer's cards one picture at a time, then shows the result and **Deal again**, which posts the next hand under it |
| `.rl 50 red` (or `.roulette`; several bets: `.rl 50 red, 25 17`) | Joins the open roulette round, or opens one, and its card goes up under the bet. Every bet after it joins the round, moves its close back a little and updates the card. The card's **Red**, **Black**, **Odd** and **Even** buttons ask how much in a small form, and **Other bet** takes anything `.rl` takes. At the close the ball rolls on the card, then the number shows with everyone's result, winners first. Players on the site bet on the same round. A card more than 4 messages up the channel goes up again under the next bet, at most once every 6 seconds, so a rush of bets does not keep it jumping. Bets that pile up while the card is being edited show together in the next edit, so a rush before the close does not run into Discord's edit limit, and a bot restarted mid-round picks its card up again from the next bet made on it |
| `.cf 50 heads` (or `.flip`, `.coinflip`; `.cf t 50` works too) | The coin goes up at once and lands on the casino's answer. Its **Heads** and **Tails** buttons flip again at the same bet, and the message keeps a tally of its flips. With no side named it calls the side the member called last |
| `.work` (or `.w`), `.slut`, `.crime` | Income, posted for everyone as on the site: what the member did, what it paid or cost, and when it is ready again. A big crime gets a **Big score** heading. The second command's name is the casino's `hustle_name` setting |
| `.collect` | The rank's income and the daily streak bonus |
| `.dep 500`, `.with 500` (or `.deposit`, `.withdraw`) | Moves chips into the vault, safe from steals, or back out. One move a game day |
| `.rob @alice` (or `.rob alice`, `.steal`) | Tries to steal from a player, and posts how it went for everyone. A player the bot heard of in the last five minutes is robbed in one call to the casino |
| `.rob` alone | Lists everyone the member could rob, with what a steal would take or why not (tried today, immune, too poor, hit today's cap, empty wallet), worked out as the site's target list does, and a **Rob** button for each target |
| `.shop` (or `.store`) | Posts a button that opens the member's shop, shown to them alone: a shield charge, the day's extra steal attempt and the next rank, priced from their wallet, with each button off and the reason shown when it cannot be bought. A purchase answers on the shop itself |
| `.bal` (or `.balance`) | The member's chips, vault, rank, place and the season's end. `.bal @alice` or `.bal alice` shows someone else's |
| `.lb` (or `.leaderboard`, `.top`) | The season's top ten by net worth, and where the member stands |
| `.help` (or `.commands`) | Every command in four groups (games, earning, steals and the vault, standings), one to a line, each led by its card's mark and short enough to fit a phone, in the casino's own words for them, with where to start at the top |
| `.admin` | Points to the admin panel on the site; the bot never changes the casino's settings |
| `.crash`, `.mines`, `.plinko`, `.slots`, `.rr`, `.race` | Says the game is not open yet |

- The bot answers only in one channel, and only members with one role. Everyone else is ignored, and their clicks do nothing.
- Typed commands are never deleted, and the bot never asks for Manage Messages. Games, income, steals, vault moves, balances and the leaderboard stay. Hints (a typo, a missing bet, a cooldown, a refusal) delete themselves after 20 seconds; `.help` after a minute. A click on someone else's hand, coin, steal list or shop door answers only the member who clicked. A click on a hand that moved on (played on the site, or stood by the table while idle) shows on the message how it ended.
- Nobody is pinged, not even by a reply or a mention in a name.
- A double click does a thing once. While a member's press of a hand's move, **Deal again**, a coin's side, **Buy**, **Rob** or **Grab** is being answered, their second press on that message is answered and changes nothing.
- The casino's own words, written for the site, read right in Discord: "in the Shop" becomes "with .shop" (or the renamed command), the site's "reload the page" advice goes, and a result line from the site ends as a sentence.
- When the casino is slow to answer a typed command or a **Deal again** (a database waking up), the bot shows it is typing until the answer is in: after a second, or at once after five quiet minutes. A slow click shows Discord's own loading state.
- The bot's status, under its name in the member list, says where to play: `.bj 100 in #casino`.
- A member's first command makes their player on the preview, with the season's starting chips and no password (they cannot sign in to the site with it). If the preview has no season yet, the first command starts a test season, like the test accounts do.
- That first command also posts a **welcome** for the channel, once, before the command's answer: the member's starting chips, where to start (`.bj 100`, `.cf 50 heads`, `.work` when they run low) and a **How to play** button that shows `.help` to whoever presses it, only them.

## One look

Every card is built the same way (`ui.ts`), so the channel reads as one casino:

- **A mark first.** A game's card leads its heading with the game's mark (two fanned cards for blackjack, the wheel for roulette, the coin for the coin flip), and every other card with its own icon: 💼 work, 🦹 a steal, 🔒 the vault, 👛 a balance, 🏆 the leaderboard, 🛒 the shop. One list of them, `ICONS`, keeps them the same everywhere.
- **Colors that mean one thing.** Gold when chips came in (and for a drop's offer and the leaderboard's trophy, as on the site), red only for a loss, violet for a game in play, blue for information, grey for closed or nothing changed.
- **Never color alone.** A win or a loss is always said in words or signs too (wins, loses, **+250**, **−100**, robbed, caught, a fine), so it reads the same without color, on a phone, and to a screen reader. Each emoji's name says what it shows, and Discord reads that name out.
- `tests/discord/unit/look.test.ts` checks every card for all three.

## News in the channel

After a command or a click the casino answered, the bot asks the casino for its news (`GET /api/discord/news`), at most once a minute, so the database is awake for it anyway: news never wakes it, and a channel nobody plays in gets none. Each post is from the last 15 minutes, and the bot posts the newest 5 at most, in one message, each in its own color.

- **Chat drops** go up as a card with a **Grab** button. Anyone with the role can grab a share; the card names who did, counts grabs on the site too (and two members grabbing at once), and closes when the shares are gone, a newer drop lands or the season ends.
- **The site's news:** rank unlocks and rank-ups, the season's last day, and steals, big wins and big crimes by players on the site. A Discord player's own steal, round or income is not repeated: the bot already posted it.
- On start the bot asks for open drops only, so a restart never posts old news again.

## The casino's settings

The bot reads the casino's settings (`GET /api/discord/hello`) when it starts and again at most every 10 minutes, after a command: each command's words and the prefix (an admin's rename on the site renames the command in Discord, and `.help` shows the new words), the minimum bet, the second income command's name, and the steal, shield and rank numbers its cards show. The casino still decides every amount; the bot only names them.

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
- **Emojis** are the app's own (an app may own 2,000; they need no Use External Emojis permission): 53 cards, 3 coin faces, 37 roulette balls, the marks for blackjack's and roulette's headings (two cards fanned, and the wheel) and 2 that move, 97 in all. Each is named in words, because Discord shows the name when an emoji is pointed at or held and a screen reader reads it out: `ace_of_spades`, `card_face_down`, `coin_heads`, `red_17`, `blackjack_cards`, `roulette_wheel`, `coin_flipping`, `ball_rolling`. The two that move are looping GIFs: the coin turning over while it is in the air, and the ball running round the wheel while a spin is drawn. On start the bot uploads whichever of the pictures in `assets/` are missing, once per app, and replaces any drawn by an older version of its art (from a set's second version on, its names end `_v2`) or named before the names were words. Until they are there, they show as text: `A♠` for a card, 👑 and ⭐ for the coin, `🔴 17` for a ball, 🃏 and 🎡 for the marks, 🪙 and 🎡 for the two that move (or the still coin and wheel, if only the moving ones are missing). Members who turned off animated emojis in Discord see the first frame. The cards are drawn from the site's card art by `scripts/discord/card-emojis.ts`; the coins, balls, the wheel and the two that move from the site's coin flip and roulette colors, icons and small wheel by `scripts/discord/game-emojis.ts` (its GIFs need ffmpeg).

## Running it

**On Railway.** `railpack.json` at the repo root tells Railway's builder what to do: Node 24, no build (Node runs the TypeScript as it is), and `node bot/main.ts` to start, so Railway's stop signal reaches the bot and it saves its last timings before it goes. The bot only makes outgoing connections, so it needs no domain or port. Its log shows, on start:

```
[bot] starting at 956e682.
[casino] connected to https://deploy-preview-23--playanzul.netlify.app (deploy-preview): Test season, ending ...
[discord] signed in as Anzul Casino#1234.
[discord] playing in #casino for members with @Players (5 cached).
[emojis] 97 of 97 emojis ready, 97 uploaded now.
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
- A steal on a player the bot heard of in the last five minutes, and a **Rob** button, ask the casino once: the steal itself, which checks everything again.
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

Each line goes to the bot's log (`[timing] command bj ok · 812 ms (...)`) and, in batches, to the preview's database: a minute after the first sample, or at once when a hundred are waiting, one call at a time, so a busy night spends about one call a minute on the log. The summary is at `GET /api/discord/timings` on the preview (open it in a browser signed in as `test`; `?since=2026-12-05T01:00:00Z` limits it to the night): typical (p50), p90 and slowest times overall, warm, by command and button, every cold first command, the ten slowest, and the refusals.

## Files

| File | What |
| --- | --- |
| `main.ts` | Starts the bot: settings, checks, Discord events, shutdown |
| `handlers.ts` | The channel and role gate, then each command and click to its feature; the casino's settings and news after each call |
| `kit.ts` | What every feature shares: answering a command, a click and its deferral, hints that delete themselves, timers |
| `blackjack.ts`, `views.ts` | Blackjack, and its table as pictures |
| `roulette.ts` | The roulette round's card, its quick bets and forms, and its clock |
| `coinflip.ts` | The coin flip and its buttons |
| `economy.ts` | Work, the second income command, crime and collect |
| `heist.ts` | Steals, the list of who can be robbed, and the vault |
| `shop.ts` | The shop, shown to its member alone |
| `standings.ts`, `players.ts` | `.bal` and `.lb`, and finding a player a member names |
| `news.ts` | The casino's news and chat drops in the channel |
| `help.ts` | `.help`, `.admin`, and the welcome a new member gets |
| `ui.ts` | The building blocks of every card: colors, icons, text, buttons |
| `commands.ts` | Reading `.bj 100`, the casino's words for each command, and suggesting a fix for a typo |
| `casino.ts` | The signed API client: joins new members, retries once, times each call, keeps connections open and warms the function |
| `timing.ts` | The timing log |
| `emojis.ts`, `cards.ts`, `assets/` | The bot's emojis: cards, coins, roulette balls, the games' marks, and the coin and ball in motion |
| `config.ts` | The settings |

The casino's side is `server/features/discord/`, `server/lib/bot.ts` and `netlify/functions/discord-api.ts`, bundled on Netlify by `scripts/discord/bundle-function.ts`. Tests are in `tests/discord/`: `bot-handlers.test.ts` plays whole hands through a stand-in Discord against the real API and database, `bot-features.test.ts` does the same for every other command, button, form and the news, `soak.test.ts` has ten members play every command and button at once, wave after wave, and checks that every chip is where the ledger says, `features.test.ts` checks every card against Discord's limits, `look.test.ts` checks every card's mark, colors and words, and `bundle.test.ts` plays a hand through the bundled function. `SOAK_WAVES=40 npx vitest run tests/discord/integration/soak.test.ts --silent=false` runs a longer soak and prints how long each command took and which calls it made.
