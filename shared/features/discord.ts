/**
 * The Discord bot prototype (Tyton, Dec 1, 2026): what the bot and the
 * server share. The bot (bot/) is one more client of the API. It signs each
 * request with BOT_API_SECRET and names the Discord member it acts for; the
 * server checks the signature and treats that member's player like a
 * signed-in one (server/lib/bot.ts). Signed requests work only where the
 * test accounts do: deploy previews, branch deploys and local development,
 * never the live site.
 *
 * Pure values and schemas, so the bot, the server and the tests share them.
 * The signing itself is in server/lib/bot.ts, which the bot imports too.
 */
import { z } from 'zod'

import { COMMAND_KEYS, type ConfigValues } from '../config.ts'
import type { EconomyState } from './economy.ts'
import type { HeistState } from './heist.ts'

/** The headers a signed request carries. */
export const BOT_HEADERS = {
  /** When the bot signed it, in Unix milliseconds. */
  time: 'x-anzul-bot-time',
  /** The Discord member the request acts for, or empty for the bot's own requests. */
  user: 'x-anzul-bot-user',
  /** `v1=` and the HMAC-SHA256 of the canonical text, in hex. */
  signature: 'x-anzul-bot-signature',
} as const

export const BOT_SIGNATURE_VERSION = 'v1'

/** How far apart the bot's clock and the server's may be before a signature is refused. */
export const BOT_CLOCK_WINDOW_MS = 60_000

/** A Discord id (a snowflake): 17 to 20 digits. */
export const SNOWFLAKE_PATTERN = /^\d{17,20}$/

/** Discord counts time from the first moment of 2015, in milliseconds. */
export const DISCORD_EPOCH_MS = 1_420_070_400_000

/** When Discord made the thing with this id: a message, a click, a member. */
export function snowflakeTime(id: string): number {
  return Number(BigInt(id) >> 22n) + DISCORD_EPOCH_MS
}

export interface CanonicalRequest {
  method: string
  /** The path and the query string, such as /api/discord/balance or /api/x?a=1. */
  path: string
  /** Unix milliseconds, as sent in the time header. */
  time: string
  /** The Discord member's id, or empty. */
  user: string
  /** The sha256 of the raw body in hex; the hash of nothing for a body-less request. */
  bodyHash: string
}

/** The text both sides sign, one part per line, so no part can run into the next. */
export function canonicalRequest(request: CanonicalRequest): string {
  return [
    BOT_SIGNATURE_VERSION,
    request.method.toUpperCase(),
    request.path,
    request.time,
    request.user,
    request.bodyHash,
  ].join('\n')
}

// ---------------------------------------------------------------- inputs

/** POST /api/discord/join: the member as Discord names them. The server cleans both. */
export const DiscordJoinInput = z.strictObject({
  /** Their Discord username, which becomes the casino username where it fits. */
  username: z.string().max(64),
  /** Their name in the server (nickname, display name or username). */
  displayName: z.string().max(100),
})
export type DiscordJoinInput = z.infer<typeof DiscordJoinInput>

export const TIMING_KINDS = ['command', 'button'] as const
export type TimingKind = (typeof TIMING_KINDS)[number]

const Ms = z.int().min(0).max(600_000)

/**
 * One command or click, timed by the bot. `totalMs` runs from when Discord
 * made the message or the click to when Discord stamped the reply or edit
 * that answered it, both on Discord's clock. The parts say where the time
 * went: Discord handing the event to the bot, the bot's calls to the casino,
 * and the time inside those calls' functions.
 */
export const TimingSample = z.strictObject({
  /** When Discord made the message or the click. */
  at: z.iso.datetime(),
  kind: z.enum(TIMING_KINDS),
  /** The command or button: bj, work, bal, hit, stand, double, split, again. */
  name: z.string().regex(/^[a-z]{1,16}$/),
  /** ok, or the refusal's code, such as cooldown or insufficient_funds. */
  outcome: z.string().regex(/^[a-z_]{1,40}$/),
  totalMs: Ms,
  /** From Discord making the event to the bot receiving it. Can dip below 0 by clock skew. */
  gatewayMs: z.int().min(-60_000).max(600_000).nullable(),
  /** The bot's calls to the casino, added up. */
  apiMs: Ms.nullable(),
  /** Time inside those calls' functions, from their Server-Timing headers. */
  serverMs: Ms.nullable(),
  apiCalls: z.int().min(0).max(20),
  /** The bot told Discord to wait (the casino took over 1.5 seconds) before answering. */
  deferred: z.boolean(),
  /** Seconds since the bot's previous call to the casino; null for its first. */
  idleSeconds: z.int().min(0).nullable(),
  /** A finished hand's dealer reveal, paced on purpose: from the first edit to the last. */
  revealMs: Ms.nullable(),
})
export type TimingSample = z.infer<typeof TimingSample>

/** POST /api/discord/timings */
export const TimingBatch = z.strictObject({ samples: z.array(TimingSample).min(1).max(100) })
export type TimingBatch = z.infer<typeof TimingBatch>

/**
 * A command after this long without any call from the bot may have found
 * the database asleep: Netlify puts it to sleep after 5 idle minutes. The
 * site's own players can wake it in between, so it is a may, not a must.
 */
export const COLD_AFTER_SECONDS = 300

// ---------------------------------------------------------------- responses

/**
 * The casino's settings the bot reads: its command words, renamed in the
 * admin panel, and the numbers its answers name. Chips as plain numbers,
 * shares in basis points.
 */
export interface DiscordSettings {
  /** What starts a command, such as the dot in .bj 50. */
  prefix: string
  /** Every command's words, by its setting's key: command_blackjack -> ['bj', 'blackjack']. */
  commands: Record<string, string[]>
  /** The third income command's name, such as Slut. */
  hustleName: string
  minBet: number
  /** The coin flip's house edge, in basis points. */
  coinflipEdgePct: number
  shieldPricePct: number
  shieldPriceMin: number
  shieldMaxCharges: number
  shieldWeeklyLimit: number
  extraStealPricePct: number
  extraStealPriceMin: number
  /** The vault holds at most this share of net worth. */
  vaultCapPct: number
  /** Chance an unshielded steal works. */
  stealSuccessPct: number
  /** Players with less net worth than this cannot be robbed. */
  stealFloor: number
  /** What a steal takes, as the site's target list works it out (shared/features/heist.ts). */
  stealBaseRate: number
  stealPerRank: number
  stealMaxRate: number
  stealDownRate: number
  /** The smallest steal: a player it would take less from cannot be picked. */
  stealMinTake: number
  stealFinePct: number
  /** Most of their net worth a player can lose to steals in a game day. */
  dailyLossCapPct: number
}

/** The settings the bot reads, from the casino's config. */
export function discordSettings(config: ConfigValues): DiscordSettings {
  return {
    prefix: config.command_prefix,
    commands: Object.fromEntries(COMMAND_KEYS.map((key) => [key, [...config[key]]])),
    hustleName: config.hustle_name,
    minBet: Number(config.min_bet),
    coinflipEdgePct: config.coinflip_edge_pct,
    shieldPricePct: config.shield_price_pct,
    shieldPriceMin: Number(config.shield_price_min),
    shieldMaxCharges: config.shield_max_charges,
    shieldWeeklyLimit: config.shield_weekly_limit,
    extraStealPricePct: config.extra_steal_price_pct,
    extraStealPriceMin: Number(config.extra_steal_price_min),
    vaultCapPct: config.vault_cap_pct,
    stealSuccessPct: config.steal_success_pct,
    stealFloor: Number(config.steal_floor),
    stealBaseRate: config.steal_base_rate,
    stealPerRank: config.steal_per_rank,
    stealMaxRate: config.steal_max_rate,
    stealDownRate: config.steal_down_rate,
    stealMinTake: Number(config.steal_min_take),
    stealFinePct: config.steal_fine_pct,
    dailyLossCapPct: config.daily_loss_cap_pct,
  }
}

/** GET /api/discord/hello: the bot checks its setup when it starts, and reads the settings. */
export interface DiscordHello {
  /** Netlify's deploy context, such as deploy-preview. */
  deploy: string | null
  season: { id: number; name: string; endsAt: string } | null
  settings: DiscordSettings
}

/** One player on the season's leaderboard, as GET /api/discord/players lists them. */
export interface DiscordPlayer {
  userId: string
  /** Their Discord id, when they play through the bot. */
  discordId: string | null
  username: string
  displayName: string
  /** The rank they bought (a tier in code), such as bronze. */
  tier: string
  balance: number
  vault: number
  netWorth: number
  /** Their place on the leaderboard, 1 for first. */
  place: number
}

/** GET /api/discord/players: the season's leaderboard, with who plays through Discord. */
export interface DiscordPlayers {
  /** The member who asked: their player's id. */
  me: string
  season: { id: number; name: string; endsAt: string; over: boolean } | null
  /** Best first, as the leaderboard orders them. */
  players: DiscordPlayer[]
}

/** GET /api/discord/shop: everything the shop shows, in one answer. */
export interface DiscordShop {
  /** The wallet, in chips. */
  balance: number
  /** Null before the player has a wallet's economy. */
  economy: EconomyState | null
  heist: HeistState
}

/** POST /api/discord/join */
export interface DiscordJoined {
  user: { id: string; username: string; displayName: string }
  /** The player was made just now. */
  created: boolean
  /** Their wallet in the running season, or null when no season is running. */
  wallet: { balance: number; vault: number } | null
}

/** GET /api/discord/balance: what .bal shows. */
export interface DiscordBalance {
  userId: string
  displayName: string
  balance: number
  vault: number
  /** The rank they bought (a tier in code), such as bronze. */
  tier: string
  /** Their place on the leaderboard, 1 for first. */
  place: number
  players: number
  season: { name: string; endsAt: string; over: boolean }
}

export interface TimingStats {
  count: number
  p50: number | null
  p90: number | null
  max: number | null
}

/** GET /api/discord/timings: the test night's numbers. */
export interface TimingSummary {
  from: string | null
  to: string | null
  all: TimingStats
  /** Answers that did not need the casino to wake up first. */
  warm: TimingStats
  byName: (TimingStats & {
    kind: TimingKind
    name: string
    apiP50: number | null
    serverP50: number | null
  })[]
  /** Every command that came after COLD_AFTER_SECONDS or more without a call. */
  cold: Omit<TimingSample, 'kind'>[]
  /** The ten slowest answers. */
  slowest: Omit<TimingSample, 'kind'>[]
  /** How many were refused, by code. */
  outcomes: Record<string, number>
}

// ---------------------------------------------------------------- news

/**
 * News older than this is not posted in the channel: the bot asks for news
 * only after commands, so after a quiet hour the first command would
 * otherwise bring the whole hour's posts.
 */
export const NEWS_FRESH_MINUTES = 15
/** At most this many posts at a time; the newest are kept. */
export const NEWS_MOST = 5

/** GET /api/discord/news: posts after the one the bot saw last. */
export const DiscordNewsInput = z.strictObject({
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
})
export type DiscordNewsInput = z.infer<typeof DiscordNewsInput>

/** What a post is about, for its picture in the channel. */
export const NEWS_KINDS = ['drop', 'steal', 'round', 'income', 'news'] as const
export type NewsKind = (typeof NEWS_KINDS)[number]

/** A chat drop, as the channel's drop card shows it. Chips as plain numbers. */
export interface DiscordDrop {
  id: number
  pot: number
  winners: number
  share: number
  /** Still has shares, and no newer drop has landed. */
  open: boolean
  /** Who grabbed a share so far, first first. */
  grabbed: { userId: string; displayName: string; amount: number }[]
}

/** One post from the casino's stream, as the channel shows it. */
export interface DiscordNewsItem {
  /** The chat post's id. */
  id: number
  kind: NewsKind
  tone: 'win' | 'loss' | 'info'
  /** The post's words, plain text, as the site's stream shows them. */
  body: string
  createdAt: string
  /** For a drop: the drop as it stands. */
  drop?: DiscordDrop
}

/** GET /api/discord/news */
export interface DiscordNews {
  /** Ask for news after this post next time. */
  latest: number
  /** Oldest first. */
  items: DiscordNewsItem[]
}
