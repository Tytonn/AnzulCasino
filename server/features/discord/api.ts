/**
 * The Discord bot prototype's endpoints (Tyton, Dec 1, 2026), served by
 * netlify/functions/discord-api.ts. What only the bot needs:
 *
 *   GET  /api/discord/hello     the bot checks its setup when it starts
 *   POST /api/discord/join      { username, displayName } -> the member's player, made on first use
 *   GET  /api/discord/balance   what .bal shows: wallet, vault, rank and place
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
import { z } from 'zod'

import {
  type DiscordBalance,
  type DiscordHello,
  DiscordJoinInput,
  TimingBatch,
} from '../../../shared/features/discord.ts'
import { db } from '../../lib/db.ts'
import { usesCopyDatabase } from '../../lib/deploy.ts'
import { ApiError, badRequest, notFound } from '../../lib/errors.ts'
import { blackjackRoutes } from '../../games/blackjack/api.ts'
import { type AnyRoute, createApi, route } from '../../lib/http.ts'
import { currentSeason, runningSeason, standings } from '../../lib/seasons.ts'
import { economyRoutes } from '../economy/api.ts'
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
      const season = await runningSeason()
      return {
        deploy: ctx.deploy?.context ?? null,
        season: season
          ? { id: season.id, name: season.name, endsAt: season.endsAt.toISOString() }
          : null,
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
  'POST /api/economy/work',
] as const

/**
 * The same routes under /api/discord/, unchanged: the same rules, input,
 * rate limits and idempotency, with the signature checked on the path the
 * bot called.
 */
export const botPlayRoutes: AnyRoute[] = ([...blackjackRoutes, ...economyRoutes] as AnyRoute[])
  .filter((r) => (BOT_PLAYS as readonly string[]).includes(`${r.method} ${r.path}`))
  .map((r) => ({ ...r, path: r.path.replace(/^\/api\//, '/api/discord/') }))

export const discordApi = createApi([...(discordRoutes as AnyRoute[]), ...botPlayRoutes])
