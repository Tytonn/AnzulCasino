/**
 * The casino's news for the bot's channel (Tyton, Dec 1, 2026):
 *
 *   GET /api/discord/news?after=<id>
 *
 * The bot asks after its commands, at most once a minute, while the
 * database is awake for them anyway: nothing here runs on a timer. First the
 * season's moments that ride on a request run, as GET /api/economy/state
 * runs them for the site (the final day, the end, rank unlocks, chat drops),
 * so a night played only in Discord still gets its drops, and the site sees
 * them live. Then come the system posts the channel has not seen:
 *
 * - every announcement: drops that can still be grabbed, rank unlocks and
 *   rank-ups, streaks, the final day, the admin's giveaways;
 * - steals, big wins and losses, and big crimes by players on the site;
 * - never what the bot answered in the channel already: a Discord player's
 *   steal, round or income result, or a .bal or .lb post.
 *
 * Only posts from the last NEWS_FRESH_MINUTES, and the newest NEWS_MOST of
 * those. Without `after` the bot has just started, and only a drop that can
 * still be grabbed comes, so a restart never posts old news twice.
 */
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm'

import { chatMessages, users } from '../../../db/schema/core.ts'
import type { SystemMeta } from '../../../shared/chat.ts'
import {
  type DiscordDrop,
  type DiscordNews,
  type DiscordNewsItem,
  NEWS_FRESH_MINUTES,
  NEWS_MOST,
  type NewsKind,
} from '../../../shared/features/discord.ts'
import { dropFromMeta } from '../../../shared/features/economy.ts'
import { loadConfig } from '../../lib/config.ts'
import { db } from '../../lib/db.ts'
import { publish } from '../../lib/live.ts'
import { runningSeason, type Season } from '../../lib/seasons.ts'
import { landDrop, recentDrops } from '../economy/drops.ts'
import { announceUnlocks } from '../economy/unlocks.ts'
import { advanceSeasons } from '../season/lifecycle.ts'

/** Posts read at a time, newest first. Only the newest NEWS_MOST are kept. */
const NEWS_SCAN = 50

/**
 * Moves the season on if one of its moments has come, as the economy's GET
 * does, and returns the running season. A failure is logged and never fails
 * the request: the news still comes.
 */
export async function seasonMoments(ctx: {
  now: Date
  waitUntil(promise: Promise<unknown>): void
}): Promise<Season | null> {
  try {
    const running = await runningSeason()
    const config = await loadConfig(db())
    const events = await advanceSeasons(running, config, ctx.now)
    if (running) {
      events.push(...(await announceUnlocks(running, config, ctx.now)))
      events.push(...(await landDrop(running, config, ctx.now)))
    }
    if (events.length > 0) ctx.waitUntil(publish(events))
    return running
  } catch (error) {
    console.error('[discord] could not move the season on', error)
    return null
  }
}

/** What a post is about, by its meta. */
export function newsKind(meta: SystemMeta): NewsKind {
  if (dropFromMeta(meta)) return 'drop'
  if (meta.income) return 'income'
  if (meta.roundId !== undefined) return 'round'
  // The game's other posts are steals and lookups, and lookups never come.
  if (meta.category === 'game') return 'steal'
  return 'news'
}

/**
 * Whether the channel should see a post. `viaBot` holds the players who play
 * through the bot: it answered their games in the channel itself.
 */
export function isNews(meta: SystemMeta, viaBot: ReadonlySet<string>): boolean {
  if (meta.lookup) return false
  const kind = newsKind(meta)
  const theirs = meta.userId !== undefined && viaBot.has(meta.userId)
  if (theirs && (kind === 'steal' || kind === 'round' || kind === 'income')) return false
  // Every work and hustle posts on the site; only a big crime is news here.
  if (kind === 'income') return meta.income?.big === true
  return true
}

/** A drop as it stands, with who grabbed it by player id. */
type DropNow = Omit<DiscordDrop, 'grabbed'> & { claims: { userId: string; amount: number }[] }

/** The season's latest drops as they stand: still open or not, and who grabbed them. */
async function dropsNow(season: Season | null, now: Date): Promise<Map<number, DropNow>> {
  const drops = new Map<number, DropNow>()
  if (!season) return drops
  const running = now >= season.startsAt && now < season.endsAt
  for (const { id, pot, winners, share, open, claims } of await recentDrops(
    db(),
    season.id,
    running,
  )) {
    drops.set(id, { id, pot, winners, share, open, claims })
  }
  return drops
}

export async function discordNews(
  ctx: { now: Date; waitUntil(promise: Promise<unknown>): void },
  after: number | null,
): Promise<DiscordNews> {
  const season = await seasonMoments(ctx)
  const rows = await db()
    .select({
      id: chatMessages.id,
      body: chatMessages.body,
      meta: chatMessages.meta,
      createdAt: chatMessages.createdAt,
    })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.kind, 'system'),
        isNull(chatMessages.deletedAt),
        gt(chatMessages.id, after ?? 0),
        sql`${chatMessages.createdAt} > now() - make_interval(mins => ${NEWS_FRESH_MINUTES})`,
      ),
    )
    .orderBy(desc(chatMessages.id))
    .limit(NEWS_SCAN)
  const latest = rows[0]?.id ?? after ?? 0
  if (rows.length === 0) return { latest, items: [] }

  const posts = rows.reverse().map((row) => ({
    ...row,
    meta: (row.meta ?? {}) as SystemMeta,
  }))
  const drops = posts.some((p) => dropFromMeta(p.meta))
    ? await dropsNow(season, ctx.now)
    : new Map<number, DropNow>()

  const named = new Set<string>()
  for (const post of posts) if (post.meta.userId) named.add(post.meta.userId)
  for (const drop of drops.values()) for (const claim of drop.claims) named.add(claim.userId)
  const people =
    named.size === 0
      ? []
      : await db()
          .select({ id: users.id, displayName: users.displayName, discordId: users.discordId })
          .from(users)
          .where(inArray(users.id, [...named]))
  const viaBot = new Set(people.filter((p) => p.discordId !== null).map((p) => p.id))
  const nameOf = new Map(people.map((p) => [p.id, p.displayName]))

  const items: DiscordNewsItem[] = []
  for (const post of posts) {
    const kind = newsKind(post.meta)
    if (after === null && kind !== 'drop') continue
    if (!isNews(post.meta, viaBot)) continue
    const item: DiscordNewsItem = {
      id: post.id,
      kind,
      tone: post.meta.tone ?? 'info',
      body: post.body,
      createdAt: post.createdAt.toISOString(),
    }
    if (kind === 'drop') {
      const announced = dropFromMeta(post.meta)
      const drop = announced ? drops.get(announced.id) : undefined
      // A drop that is gone or closed is old news: its card would only say so.
      if (!drop?.open) continue
      const { claims, ...rest } = drop
      item.drop = {
        ...rest,
        grabbed: claims.map((c) => ({
          userId: c.userId,
          displayName: nameOf.get(c.userId) ?? 'Someone',
          amount: c.amount,
        })),
      }
    }
    items.push(item)
  }
  return { latest, items: items.slice(-NEWS_MOST) }
}
