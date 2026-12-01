/**
 * Discord members as players (Tyton, Dec 1, 2026). The first time a member
 * plays, the bot asks for their player: one is made with their Discord name
 * and no password, linked by `users.discord_id`, and put in the running
 * season with the starting balance like any late joiner. On a preview
 * without a running season, a test season starts, as when a test account
 * signs in (server/core/test-accounts.ts).
 *
 * Only signed requests reach this, and those work only on deploy previews,
 * branch deploys and local development (server/lib/bot.ts).
 */
import { randomInt } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'

import { users } from '../../../db/schema/core.ts'
import { DisplayName, USERNAME_PATTERN } from '../../../shared/accounts.ts'
import { AVATAR_COLORS } from '../../../shared/avatars.ts'
import type { DiscordJoined, DiscordJoinInput } from '../../../shared/features/discord.ts'
import { seasonPhase } from '../../../shared/seasons.ts'
import { createTestSeason } from '../../core/test-accounts.ts'
import { loadConfig } from '../../lib/config.ts'
import { db, dbNow, type Tx } from '../../lib/db.ts'
import { ApiError } from '../../lib/errors.ts'
import { type Outgoing, publish, walletEvents } from '../../lib/live.ts'
import { joinSeason, runningSeason, seasonStateEvent, startedSeason } from '../../lib/seasons.ts'
import { readWallet } from '../../lib/wallet.ts'

/**
 * What a Discord player has for a password: not a hash, so no password ever
 * matches it (verifyPassword in server/lib/passwords.ts), and the player
 * signs in only through Discord.
 */
export const NO_PASSWORD = 'discord'

const NAME_MAX = 20

/** A Discord name as a display name: cleaned like any other, cut to fit, or null if nothing is left. */
export function displayNameFrom(name: string): string | null {
  const cut = Array.from(name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
    .slice(0, NAME_MAX)
    .join('')
  const parsed = DisplayName.safeParse(cut)
  return parsed.success ? parsed.data : null
}

/**
 * Usernames to try for a member, best first: their Discord username where it
 * fits the casino's rules, the same with a few digits, and last a name from
 * their Discord id, which no one else has.
 */
export function usernameCandidates(discordUsername: string, discordId: string): string[] {
  const base = discordUsername
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 16)
  const tries: string[] = []
  if (USERNAME_PATTERN.test(base)) tries.push(base)
  const short = (base || 'player').slice(0, 11)
  for (let i = 0; i < 3; i++) tries.push(`${short}_${randomInt(1000, 10_000)}`)
  tries.push(`dc_${discordId.slice(-13)}`)
  return tries
}

/** An avatar color picked by the member's id, so each Discord player keeps one. */
function colorFor(discordId: string) {
  return AVATAR_COLORS[Number(BigInt(discordId) % BigInt(AVATAR_COLORS.length))] ?? 'violet'
}

interface Player {
  id: string
  username: string
  displayName: string
  disabledAt: Date | null
}

async function createPlayer(
  tx: Tx,
  discordId: string,
  discordUsername: string,
  displayName: string,
): Promise<Player> {
  for (const username of usernameCandidates(discordUsername, discordId)) {
    const [made] = await tx
      .insert(users)
      .values({
        username,
        passwordHash: NO_PASSWORD,
        displayName,
        avatarColor: colorFor(discordId),
        discordId,
      })
      // Only a taken username can clash: the member's own lock is held.
      .onConflictDoNothing()
      .returning({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        disabledAt: users.disabledAt,
      })
    if (made) return made
  }
  throw new Error(`No free username for Discord member ${discordId}`)
}

/**
 * Finds or makes the member's player, keeps its name in step with Discord,
 * and puts it in the running season. Safe to repeat: a second call changes
 * nothing but a new name.
 */
export async function joinDiscordMember(
  discordId: string,
  input: DiscordJoinInput,
): Promise<DiscordJoined> {
  const displayName =
    displayNameFrom(input.displayName) ?? displayNameFrom(input.username) ?? 'Player'
  // Starts a season whose start time has come, as any page load would.
  await runningSeason()

  const done = await db().transaction(async (tx) => {
    // Two first commands from one member at once make one player.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`anzul:discord:${discordId}`}))`)
    const [found] = await tx
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        disabledAt: users.disabledAt,
      })
      .from(users)
      .where(eq(users.discordId, discordId))
    let player = found ?? (await createPlayer(tx, discordId, input.username, displayName))
    if (player.disabledAt) {
      throw new ApiError(403, 'disabled', 'This player has been turned off by the admin.')
    }
    if (found && found.displayName !== displayName) {
      await tx.update(users).set({ displayName }).where(eq(users.id, found.id))
      player = { ...found, displayName }
    }

    let season = await startedSeason(tx)
    let seasonCreated = false
    if (!season) {
      // The same lock as the test accounts', so the two never start two seasons.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('anzul:test-accounts'))`)
      season = await startedSeason(tx)
      if (!season) {
        season = await createTestSeason(tx, player.id)
        seasonCreated = season !== null
      }
    }
    const joined = season ? await joinSeason(tx, season, player.id) : null
    const wallet = season ? await readWallet(tx, season.id, player.id) : null
    return { player, created: !found, season, seasonCreated, joined, wallet }
  })

  // After the commit, as at signup: the new player shows on every leaderboard.
  const news: Outgoing[] = []
  if (done.season && done.joined) {
    news.push(...walletEvents(done.season.id, done.player.id, done.joined))
  }
  if (done.season && done.seasonCreated) {
    const { final_freeze_hours } = await loadConfig(db())
    const phase = seasonPhase(done.season, await dbNow(db()), final_freeze_hours)
    news.unshift(seasonStateEvent(done.season.id, phase))
  }
  if (news.length > 0) await publish(news)

  return {
    user: {
      id: done.player.id,
      username: done.player.username,
      displayName: done.player.displayName,
    },
    created: done.created,
    wallet: done.wallet
      ? { balance: Number(done.wallet.balance), vault: Number(done.wallet.vault) }
      : null,
  }
}
