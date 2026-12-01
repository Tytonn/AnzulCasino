/**
 * The Discord bot prototype's endpoints (Tyton, Dec 1, 2026), served by
 * netlify/functions/discord-api.ts. What only the bot needs:
 *
 *   GET  /api/discord/hello     the bot checks its setup when it starts, and reads the settings
 *   POST /api/discord/join      { username, displayName } -> the member's player, made on first use
 *   GET  /api/discord/balance   what .bal shows: wallet, vault, rank and place
 *   GET  /api/discord/players   the season's leaderboard, with each player's Discord id
 *   GET  /api/discord/news      ?after= the casino's news for the channel (news.ts)
 *   GET  /api/discord/shop      the wallet, the economy and the heist state the shop shows
 *   POST /api/discord/timings   { samples } the bot's timing log
 *   GET  /api/discord/timings   ?since= the log's summary, for anyone signed in to the preview
 *
 * The bot plays through the games' own routes, like any player, and reaches
 * them here too (botPlayRoutes): /api/discord/blackjack/deal is blackjack's
 * own deal. Every call the bot makes then lands on this one function, so one
 * warm instance answers a whole night instead of three functions each
 * starting cold, and a cold start is one bundled file (scripts/discord/bundle-function.ts).
 *
 * Signed requests work only on deploy previews, branch deploys and local
 * development (server/lib/bot.ts), so every Discord player is a preview's.
 */
import { isNotNull } from 'drizzle-orm'
import { z } from 'zod'

import { users } from '../../../db/schema/core.ts'
import {
  type DiscordBalance,
  type DiscordHello,
  DiscordJoinInput,
  DiscordNewsInput,
  type DiscordPlayers,
  type DiscordShop,
  discordSettings,
  TimingBatch,
} from '../../../shared/features/discord.ts'
import { blackjackRoutes } from '../../games/blackjack/api.ts'
import { coinflipRoutes } from '../../games/coinflip/api.ts'
import { rouletteRoutes } from '../../games/roulette/api.ts'
import { loadConfig } from '../../lib/config.ts'
import { readWallet } from '../../lib/wallet.ts'
import { db } from '../../lib/db.ts'
import { usesCopyDatabase } from '../../lib/deploy.ts'
import { ApiError, badRequest, notFound } from '../../lib/errors.ts'
import { type AnyRoute, createApi, route } from '../../lib/http.ts'
import { currentSeason, runningSeason, standings } from '../../lib/seasons.ts'
import { economyRoutes } from '../economy/api.ts'
import { economyState } from '../economy/state.ts'
import { heistRoutes } from '../heist/api.ts'
import { heistState } from '../heist/state.ts'
import { discordNews } from './news.ts'
import { joinDiscordMember } from './players.ts'
import { saveTimings, timingSummary } from './timings.ts'

const NoInput = z.strictObject({})

const SummaryInput = z.strictObject({
  since: z.iso
    .datetime({ error: 'Give since as a time, such as 2026-12-05T01:00:00Z.' })
    .optional(),
})

export const discordRoutes = [
  route({
    method: 'GET',
    path: '/api/discord/hello',
    auth: 'bot',
    input: NoInput,
    run: async (ctx): Promise<DiscordHello> => {
      const [season, config] = await Promise.all([runningSeason(), loadConfig(db())])
      return {
        deploy: ctx.deploy?.context ?? null,
        season: season
          ? { id: season.id, name: season.name, endsAt: season.endsAt.toISOString() }
          : null,
        settings: discordSettings(config),
      }
    },
  }),
  route({
    method: 'POST',
    path: '/api/discord/join',
    auth: 'bot',
    input: DiscordJoinInput,
    limit: { limit: 30, windowSeconds: 60 },
    run: (ctx) => {
      if (!ctx.discordId) throw badRequest('Name the Discord member to join.', 'no_member')
      return joinDiscordMember(ctx.discordId, ctx.input)
    },
  }),
  route({
    method: 'GET',
    path: '/api/discord/balance',
    auth: 'user',
    input: NoInput,
    run: async (ctx) => {
      const season = await currentSeason()
      if (!season) throw new ApiError(409, 'no_season', 'There is no season yet.')
      const board = await standings(db(), season.id)
      const me = board.find((row) => row.userId === ctx.user.id)
      if (!me) throw new ApiError(409, 'no_wallet', 'You are not in this season yet.')
      const balance: DiscordBalance = {
        userId: me.userId,
        displayName: me.displayName,
        balance: Number(me.balance),
        vault: Number(me.vault),
        tier: me.tier,
        place: me.rank,
        players: board.length,
        season: {
          name: season.name,
          endsAt: season.endsAt.toISOString(),
          over: season.endsAt <= ctx.now,
        },
      }
      return balance
    },
  }),
  route({
    method: 'GET',
    path: '/api/discord/players',
    auth: 'user',
    input: NoInput,
    run: async (ctx): Promise<DiscordPlayers> => {
      const season = await currentSeason()
      if (!season) return { me: ctx.user.id, season: null, players: [] }
      const [board, linked] = await Promise.all([
        standings(db(), season.id),
        db()
          .select({ id: users.id, discordId: users.discordId })
          .from(users)
          .where(isNotNull(users.discordId)),
      ])
      const discordIds = new Map(linked.map((row) => [row.id, row.discordId]))
      return {
        me: ctx.user.id,
        season: {
          id: season.id,
          name: season.name,
          endsAt: season.endsAt.toISOString(),
          over: season.endsAt <= ctx.now,
        },
        players: board.map((row) => ({
          userId: row.userId,
          discordId: discordIds.get(row.userId) ?? null,
          username: row.username,
          displayName: row.displayName,
          tier: row.tier,
          balance: Number(row.balance),
          vault: Number(row.vault),
          netWorth: Number(row.netWorth),
          place: row.rank,
        })),
      }
    },
  }),
  route({
    method: 'GET',
    path: '/api/discord/shop',
    auth: 'user',
    input: NoInput,
    run: async (ctx): Promise<DiscordShop> => {
      const [season, config] = await Promise.all([runningSeason(), loadConfig(db())])
      if (!season) throw new ApiError(409, 'no_season', 'The shop opens when a season is running.')
      const [wallet, economy, heist] = await Promise.all([
        readWallet(db(), season.id, ctx.user.id),
        db().transaction((tx) => economyState(tx, season, ctx.user.id, config)),
        heistState(db(), season, ctx.user.id, config, ctx.now),
      ])
      if (!wallet) throw new ApiError(409, 'no_wallet', 'You are not in this season yet.')
      return { balance: Number(wallet.balance), economy, heist }
    },
  }),
  route({
    method: 'GET',
    path: '/api/discord/news',
    auth: 'user',
    input: DiscordNewsInput,
    run: (ctx) => discordNews(ctx, ctx.input.after ?? null),
  }),
  route({
    method: 'POST',
    path: '/api/discord/timings',
    auth: 'bot',
    input: TimingBatch,
    run: async (ctx) => ({ saved: await saveTimings(ctx.input.samples) }),
  }),
  route({
    method: 'GET',
    path: '/api/discord/timings',
    auth: 'user',
    input: SummaryInput,
    run: (ctx) => {
      if (!usesCopyDatabase(ctx.deploy)) throw notFound('There is nothing at that address.')
      return timingSummary(ctx.input.since ? new Date(ctx.input.since) : null)
    },
  }),
]

/** The game routes the bot plays, as the site serves them. */
export const BOT_PLAYS = [
  'POST /api/blackjack/deal',
  'POST /api/blackjack/move',
  'GET /api/blackjack/room',
  'POST /api/coinflip/play',
  'POST /api/roulette/bet',
  'POST /api/roulette/settle',
  'GET /api/economy/state',
  'POST /api/economy/work',
  'POST /api/economy/hustle',
  'POST /api/economy/crime',
  'POST /api/economy/collect',
  'POST /api/economy/tier',
  'POST /api/economy/drops/claim',
  'GET /api/heist/state',
  'POST /api/heist/steal',
  'POST /api/heist/shield',
  'POST /api/heist/extra-attempt',
  'POST /api/heist/vault',
] as const

/**
 * The same routes under /api/discord/, unchanged: the same rules, input,
 * rate limits and idempotency, with the signature checked on the path the
 * bot called.
 */
export const botPlayRoutes: AnyRoute[] = (
  [
    ...blackjackRoutes,
    ...coinflipRoutes,
    ...rouletteRoutes,
    ...economyRoutes,
    ...heistRoutes,
  ] as AnyRoute[]
)
  .filter((r) => (BOT_PLAYS as readonly string[]).includes(`${r.method} ${r.path}`))
  .map((r) => ({ ...r, path: r.path.replace(/^\/api\//, '/api/discord/') }))

export const discordApi = createApi([...(discordRoutes as AnyRoute[]), ...botPlayRoutes])
