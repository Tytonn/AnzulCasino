/**
 * The casino's players as the bot knows them (GET /api/discord/players): the
 * season's leaderboard, with each player's Discord id when they play through
 * the bot. The bot keeps the last list a little while, to name the players
 * on a roulette round or a steal without asking every time, and finds a
 * player a member names: a mention, a username or a display name.
 */
import type { DiscordPlayer, DiscordPlayers } from '../shared/features/discord.ts'
import type { Casino, CallSink, Member } from './casino.ts'
import { mentionedId } from './commands.ts'
import { plainName } from './ui.ts'

/** How long a list stays good enough for names. Places and balances are always asked for fresh. */
export const NAMES_FOR_MS = 5 * 60_000

export class PlayerBook {
  private readonly casino: Casino
  private latest: { list: DiscordPlayers; at: number } | null = null

  constructor(casino: Casino) {
    this.casino = casino
  }

  /** The list as the casino has it now. */
  async fresh(member: Member, sink?: CallSink): Promise<DiscordPlayers> {
    const list = await this.casino.call<DiscordPlayers>('GET', '/api/discord/players', {
      member,
      sink,
    })
    this.latest = { list, at: Date.now() }
    return list
  }

  /**
   * Every one of these players' names, asking the casino only when one is
   * missing or the list is old. A player it still cannot name is left out.
   */
  async names(
    member: Member,
    userIds: readonly string[],
    sink?: CallSink,
  ): Promise<Map<string, string>> {
    const known = this.recent()
    const has = (list: DiscordPlayers) =>
      userIds.every((id) => list.players.some((p) => p.userId === id))
    const list = known && has(known) ? known : await this.fresh(member, sink).catch(() => known)
    return new Map((list?.players ?? []).map((p) => [p.userId, p.displayName]))
  }

  /** The last name the bot heard for a player, without asking, while the list is new enough. */
  nameOf(userId: string): string | null {
    return this.recent()?.players.find((p) => p.userId === userId)?.displayName ?? null
  }

  /** The list the bot heard last, while it is new enough for names; null when there is none. */
  recent(): DiscordPlayers | null {
    return this.latest && Date.now() - this.latest.at < NAMES_FOR_MS ? this.latest.list : null
  }

  /**
   * The player a member names (findPlayer), from the list the bot has when
   * it names them, so a steal on a known player asks the casino once; else
   * from the casino's list as it is now.
   */
  async find(member: Member, typed: string, sink?: CallSink): Promise<Found> {
    const recent = this.recent()
    const found = recent ? findPlayer(recent.players, typed) : null
    if (found?.ok) return found
    return findPlayer((await this.fresh(member, sink)).players, typed)
  }
}

export type Found =
  | { ok: true; player: DiscordPlayer }
  | { ok: false; reason: 'nobody' | 'not_playing'; discordId: string | null }

/**
 * The player a member named, as the site's message box finds one: a
 * Discord mention, else a username or display name typed in full, else the
 * one player whose name starts with what was typed.
 */
export function findPlayer(players: readonly DiscordPlayer[], typed: string): Found {
  const discordId = mentionedId(typed)
  if (discordId) {
    const player = players.find((p) => p.discordId === discordId)
    return player ? { ok: true, player } : { ok: false, reason: 'not_playing', discordId }
  }
  const wanted = typed.trim().replace(/^@/, '').toLowerCase()
  if (!wanted) return { ok: false, reason: 'nobody', discordId: null }
  const exact = players.find(
    (p) => p.username.toLowerCase() === wanted || p.displayName.toLowerCase() === wanted,
  )
  if (exact) return { ok: true, player: exact }
  const starts = players.filter(
    (p) =>
      p.username.toLowerCase().startsWith(wanted) || p.displayName.toLowerCase().startsWith(wanted),
  )
  const only = starts.length === 1 ? starts[0] : undefined
  return only ? { ok: true, player: only } : { ok: false, reason: 'nobody', discordId: null }
}

/** Why nobody was found, in words: "<@123> has not played yet." */
export function notFoundText(found: Extract<Found, { ok: false }>, typed: string): string {
  if (found.discordId) return `<@${found.discordId}> has not played in the casino yet.`
  return `Nobody called ${plainName(typed.trim())} is playing this season.`
}
