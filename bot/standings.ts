/**
 * Who has what: .bal shows a member's wallet, vault, rank and place, or
 * another player's when one is named (.bal @alice), and .lb shows the
 * season's leaderboard. Both answer in public and stay.
 */
import { chipCount, formatChips } from '../shared/chips.ts'
import type { DiscordBalance, DiscordPlayer, DiscordPlayers } from '../shared/features/discord.ts'
import { isTier } from '../shared/tiers.ts'
import { CasinoError } from './casino.ts'
import { codeOf, type Feature, type Kit, refusalText } from './kit.ts'
import { findPlayer, notFoundText } from './players.ts'
import {
  ACCENT,
  container,
  divider,
  ICONS,
  ordinal,
  type Payload,
  plainName,
  relativeTime,
  text,
  TIER_COLORS,
  tierName,
} from './ui.ts'

/** .bal: the wallet, the vault, the rank bought and the place on the leaderboard. */
export function balanceView(view: DiscordBalance): Payload {
  const season = view.season.over
    ? `${plainName(view.season.name)} has ended`
    : `${plainName(view.season.name)} ends ${relativeTime(view.season.endsAt)}`
  return container(isTier(view.tier) ? TIER_COLORS[view.tier] : ACCENT.win, [
    text(`${ICONS.balance} **${plainName(view.displayName)}** has **${chipCount(view.balance)}**`),
    text(
      `-# Vault ${formatChips(view.vault)} · ${tierName(view.tier)} rank · ${ordinal(view.place)} of ${view.players} · ${season}`,
    ),
  ])
}

/** A player on the list as .bal shows them. */
export function balanceOf(player: DiscordPlayer, list: DiscordPlayers): DiscordBalance | null {
  if (!list.season) return null
  return {
    userId: player.userId,
    displayName: player.displayName,
    balance: player.balance,
    vault: player.vault,
    tier: player.tier,
    place: player.place,
    players: list.players.length,
    season: { name: list.season.name, endsAt: list.season.endsAt, over: list.season.over },
  }
}

const MEDALS = ['🥇', '🥈', '🥉'] as const

/** How many places .lb shows. */
export const BOARD_SIZE = 10

/** .lb: the season's top ten by net worth, and where the member stands. */
export function leaderboardView(list: DiscordPlayers): Payload {
  const { season, players } = list
  if (!season || players.length === 0) {
    return container(ACCENT.even, [text(`${ICONS.leaderboard} Nobody is on the leaderboard yet.`)])
  }
  const when = season.over
    ? `${plainName(season.name)} has ended`
    : `${plainName(season.name)} ends ${relativeTime(season.endsAt)}`
  const lines = players.slice(0, BOARD_SIZE).map((p) => {
    const place = MEDALS[p.place - 1] ?? `\`${String(p.place).padStart(2, ' ')}\``
    const you = p.userId === list.me ? ' ◂ you' : ''
    const name = p.place <= 3 ? `**${plainName(p.displayName)}**` : plainName(p.displayName)
    return `${place} ${name} · **${formatChips(p.netWorth)}**${you}`
  })
  const me = players.find((p) => p.userId === list.me)
  const notes = [`Net worth: wallet and vault`, `${players.length} players`]
  if (me && me.place > BOARD_SIZE) {
    notes.unshift(`You are ${ordinal(me.place)} with ${formatChips(me.netWorth)}`)
  }
  return container(ACCENT.win, [
    text(`### ${ICONS.leaderboard} Leaderboard\n-# ${when}`),
    divider,
    text(lines.join('\n')),
    text(`-# ${notes.join(' · ')}`),
  ])
}

export function standings(kit: Kit): Feature {
  return {
    commands: {
      async bal(call) {
        const { message, member, args, trace } = call
        if (!args) {
          await kit.answer(call, async () =>
            balanceView(
              await kit.casino.call<DiscordBalance>('GET', '/api/discord/balance', {
                member,
                sink: trace,
              }),
            ),
          )
          return
        }
        try {
          const list = await kit.players.fresh(member, trace)
          const found = findPlayer(list.players, args)
          if (!found.ok) {
            trace.outcome = 'not_found'
            kit.timings.add(trace.sample(await kit.hint(message, notFoundText(found, args))))
            return
          }
          const view = balanceOf(found.player, list)
          if (!view) {
            trace.outcome = 'no_season'
            kit.timings.add(trace.sample(await kit.hint(message, 'There is no season yet.')))
            return
          }
          const sent = await kit.reply(message, balanceView(view))
          kit.timings.add(trace.sample(sent.createdTimestamp))
        } catch (error) {
          if (!(error instanceof CasinoError)) throw error
          trace.outcome = codeOf(error)
          kit.timings.add(trace.sample(await kit.hint(message, refusalText(error, kit.settings()))))
        }
      },
      lb: (call) =>
        kit.answer(call, async () =>
          leaderboardView(await kit.players.fresh(call.member, call.trace)),
        ),
    },
  }
}
