/**
 * Steals and the vault in the channel. .dep 500 and .with 500 move chips
 * between the wallet and the vault, where steals cannot reach them (one move
 * a game day). .rob @alice tries to steal from a player, and .rob alone lists
 * who can be robbed, with a button for each. Every steal posts its outcome
 * for everyone, as on the site.
 */
import { ButtonStyle } from 'discord.js'

import { formatChips, formatShare } from '../shared/chips.ts'
import type { DiscordPlayer } from '../shared/features/discord.ts'
import {
  BLOCK_LABELS,
  checkTarget,
  dailyLossCap,
  type HeistState,
  type StealResponse,
  type TargetBlock,
  type TargetCheck,
  type TargetInfo,
  type VaultDirection,
  type VaultResponse,
} from '../shared/features/heist.ts'
import { CasinoError, type Member } from './casino.ts'
import { called, type Settings } from './commands.ts'
import { Click, codeOf, type CommandCall, type Feature, type Kit, refusalText } from './kit.ts'
import { notFoundText } from './players.ts'
import type { Trace } from './timing.ts'
import {
  ACCENT,
  button,
  container,
  divider,
  ICONS,
  type Payload,
  plainName,
  relativeTime,
  rows,
  text,
} from './ui.ts'

// ---------------------------------------------------------------- the vault

/** A vault move as the room reads it. */
export function vaultView(answer: VaultResponse, name: string): Payload {
  const who = `**${plainName(name)}**`
  const amount = `**${formatChips(answer.amount)}**`
  const line =
    answer.direction === 'deposit'
      ? `${ICONS.deposit} ${who} locked ${amount} in the vault, safe from steals.`
      : `${ICONS.withdraw} ${who} took ${amount} out of the vault, ready to bet.`
  return container(ACCENT.info, [
    text(line),
    text(
      `-# Wallet ${formatChips(answer.wallet.balance)} · Vault ${formatChips(answer.wallet.vault)} · One vault move a day`,
    ),
  ])
}

// ---------------------------------------------------------------- steals

/** A steal's outcome, for everyone. */
export function stealView(answer: StealResponse, thief: string, target: string): Payload {
  const { steal } = answer
  const t = `**${plainName(thief)}**`
  const v = `**${plainName(target)}**`
  const again = answer.immuneUntil
    ? `${plainName(target)} can be robbed again ${relativeTime(answer.immuneUntil)}`
    : null
  const wallet = `${plainName(thief)} has ${formatChips(answer.wallet.balance)}`
  const notes = (...parts: (string | null)[]) => text(`-# ${parts.filter(Boolean).join(' · ')}`)
  switch (steal.outcome) {
    case 'success':
      return container(ACCENT.win, [
        text(`${ICONS.rob} ${t} robbed ${v} of **${formatChips(steal.amount)}**!`),
        notes(again, wallet),
      ])
    case 'failed':
      return container(ACCENT.loss, [
        text(
          `${ICONS.caught} ${t} tried to rob ${v} and got caught: a **${formatChips(steal.fine)}** fine, paid to ${plainName(target)}.`,
        ),
        notes(wallet),
      ])
    case 'blocked':
      return container(ACCENT.info, [
        text(`${ICONS.shield} ${v}’s shield stopped ${t}. Nothing was taken.`),
        notes(again ?? 'The shield charge is spent'),
      ])
  }
}

/** Why a player cannot be robbed, for their row on the list. */
function blockWords(
  reason: TargetBlock,
  info: TargetInfo | undefined,
  settings: Pick<Settings, 'stealFloor' | 'stealMinTake'>,
): string {
  switch (reason) {
    case 'tried':
      return 'tried today'
    case 'immune':
      return info?.immuneUntil
        ? `immune, robbable again ${relativeTime(info.immuneUntil)}`
        : 'immune'
    case 'floor':
      return `under ${formatChips(settings.stealFloor)} net worth`
    case 'cap':
      return 'lost all they can today'
    case 'empty':
      return 'empty wallet'
    case 'too_little':
      return `too little in the wallet for a steal of ${formatChips(settings.stealMinTake)}`
    default:
      return BLOCK_LABELS[reason].toLowerCase()
  }
}

/**
 * Whether the member could rob a player, and what a steal would take, as the
 * site's target list works it out (src/features/heist/derive.ts), with an
 * attempt in hand: running out of attempts is said once, above the list.
 */
export function checkPlayer(input: {
  player: DiscordPlayer
  me: DiscordPlayer | undefined
  players: number
  state: HeistState
  now: number
  settings: Settings
}): TargetCheck {
  const { player, state, settings } = input
  const info = state.targets.find((t) => t.userId === player.userId)
  return checkTarget({
    phase: state.phase,
    thief: { id: input.me?.userId ?? '', rank: input.me?.place ?? input.players + 1 },
    target: {
      id: player.userId,
      rank: player.place,
      balance: BigInt(player.balance),
      netWorth: BigInt(player.netWorth),
    },
    attemptsLeft: 1,
    triedToday: info?.triedToday ?? false,
    immuneUntil: info?.immuneUntil ? Date.parse(info.immuneUntil) : null,
    now: input.now,
    capLeft:
      info !== undefined
        ? BigInt(info.capLeft)
        : dailyLossCap(BigInt(Math.max(0, player.netWorth)), settings.dailyLossCapPct),
    cfg: {
      steal_base_rate: settings.stealBaseRate,
      steal_per_rank: settings.stealPerRank,
      steal_max_rate: settings.stealMaxRate,
      steal_down_rate: settings.stealDownRate,
      steal_floor: BigInt(settings.stealFloor),
      steal_min_take: BigInt(settings.stealMinTake),
      steal_success_pct: settings.stealSuccessPct,
      steal_fine_pct: settings.stealFinePct,
    },
  })
}

/** How many players the list names, so a crowded season still fits in one message. */
const LISTED_MOST = 30

/** A rob button: the target's player id and the member it is for. */
export function robId(targetId: string, ownerId: string): string {
  return `rob:${targetId}:${ownerId}`
}

/** The list's lines, the first thirty, then how many more. */
function listed(lines: readonly string[]): string {
  if (lines.length <= LISTED_MOST) return lines.join('\n')
  const more = lines.length - LISTED_MOST
  return `${lines.slice(0, LISTED_MOST).join('\n')}\n-# and ${more === 1 ? '1 more player' : `${more} more players`}`
}

/** .rob alone: everyone the member could rob, what a steal would take, and a button for each. */
export function targetsView(input: {
  name: string
  ownerId: string
  meId: string
  players: readonly DiscordPlayer[]
  state: HeistState
  now: number
  settings: Settings
}): Payload {
  const { state, players, settings } = input
  const left = Math.max(0, state.me.attemptsAllowed - state.me.attemptsUsed)
  const head = `### ${ICONS.rob} Who to rob · ${plainName(input.name)}`
  if (state.phase !== 'open') {
    return container(ACCENT.even, [
      text(head),
      text(
        state.phase === 'final_day'
          ? 'Steals are off for the season’s final day.'
          : 'Steals open when the season is running.',
      ),
    ])
  }
  const me = players.find((p) => p.userId === input.meId)
  const lines: string[] = []
  const open: DiscordPlayer[] = []
  for (const player of players) {
    if (player.userId === input.meId) continue
    const info = state.targets.find((t) => t.userId === player.userId)
    const check = checkPlayer({
      player,
      me,
      players: players.length,
      state,
      now: input.now,
      settings,
    })
    const wallet = `wallet ${formatChips(player.balance)}`
    if (check.ok) {
      lines.push(
        `**${plainName(player.displayName)}** · ${wallet} · a steal takes **${formatChips(check.amount)}**`,
      )
      open.push(player)
    } else {
      lines.push(
        `-# ${plainName(player.displayName)} · ${wallet} · ${blockWords(check.reason, info, settings)}`,
      )
    }
  }
  const attempts =
    left > 0
      ? `${left === 1 ? '1 attempt' : `${left} attempts`} left today`
      : state.me.extraBought
        ? 'No attempts left today'
        : `No attempts left today: ${called(settings, 'shop')} sells one more`
  const parts = [
    text(
      `${head}\n-# ${attempts} · a steal works ${formatShare(settings.stealSuccessPct)} of the time, unless a shield stops it`,
    ),
    divider,
    text(listed(lines) || 'Nobody else is playing yet.'),
  ]
  if (left > 0 && open.length > 0) {
    parts.push(
      ...rows(
        open.slice(0, 25).map((player) =>
          button({
            id: robId(player.userId, input.ownerId),
            label: `Rob ${player.displayName}`,
            emoji: ICONS.rob,
            style: ButtonStyle.Danger,
          }),
        ),
      ),
    )
  }
  return container(open.length > 0 && left > 0 ? ACCENT.play : ACCENT.even, parts)
}

export function heist(kit: Kit): Feature {
  const { casino, timings } = kit

  function vault(direction: VaultDirection) {
    return async (call: CommandCall) => {
      if (!call.args) {
        await kit.hint(
          call.message,
          `Type an amount after ${call.called}, like ${call.called} 500, ${call.called} half or ${call.called} max.`,
        )
        return
      }
      await kit.answer(call, async () =>
        vaultView(
          await casino.call<VaultResponse>('POST', '/api/heist/vault', {
            member: call.member,
            body: { direction, amount: call.args },
            key: `dc-${call.message.id}`,
            sink: call.trace,
          }),
          call.member.displayName,
        ),
      )
    }
  }

  function steal(member: Member, targetId: string, key: string, trace: Trace) {
    return casino.call<StealResponse>('POST', '/api/heist/steal', {
      member,
      body: { targetId },
      key,
      sink: trace,
    })
  }

  return {
    commands: {
      dep: vault('deposit'),
      with: vault('withdraw'),
      async rob(call) {
        const { message, member, args, trace } = call
        try {
          if (!args) {
            // The list and the member's steals today, asked at once.
            const [list, state] = await Promise.all([
              kit.players.fresh(member, trace),
              casino.call<HeistState>('GET', '/api/heist/state', { member, sink: trace }),
            ])
            const sent = await kit.reply(
              message,
              targetsView({
                name: member.displayName,
                ownerId: member.id,
                meId: list.me,
                players: list.players,
                state,
                now: Date.now(),
                settings: kit.settings(),
              }),
            )
            timings.add(trace.sample(sent.createdTimestamp))
            return
          }
          // A player the bot already knows is robbed in one call; the casino checks the rest.
          const found = await kit.players.find(member, args, trace)
          if (!found.ok) {
            trace.outcome = 'not_found'
            timings.add(trace.sample(await kit.hint(message, notFoundText(found, args))))
            return
          }
          if (found.player.discordId === member.id) {
            trace.outcome = 'self'
            timings.add(trace.sample(await kit.hint(message, 'You cannot rob yourself.')))
            return
          }
          const done = await steal(member, found.player.userId, `dc-${message.id}`, trace)
          const sent = await kit.reply(
            message,
            stealView(done, member.displayName, found.player.displayName),
          )
          timings.add(trace.sample(sent.createdTimestamp))
        } catch (error) {
          if (!(error instanceof CasinoError)) throw error
          trace.outcome = codeOf(error)
          timings.add(trace.sample(await kit.hint(message, refusalText(error, kit.settings()))))
        }
      },
    },
    buttons: {
      rob: {
        ownerOf: (parts) => (parts.length === 3 ? (parts[2] ?? null) : null),
        notYours: () =>
          `Those are someone else’s targets. Pick your own with ${called(kit.settings(), 'rob')}.`,
        oneAtATime: true,
        async run(call) {
          const { interaction, clicker: member, parts } = call
          const targetId = parts[1] ?? ''
          const trace = call.trace('rob')
          const click = new Click(interaction, trace, kit.deferAfterMs)
          try {
            // The list the button came from names the target; the casino checks the rest.
            const name =
              kit.players.nameOf(targetId) ??
              (await kit.players.fresh(member, trace)).players.find((p) => p.userId === targetId)
                ?.displayName
            if (!name) {
              timings.add(trace.sample(await click.notice('That player is not in this season.')))
              return
            }
            const done = await steal(member, targetId, `dc-${interaction.id}`, trace)
            const shown = await click.show(stealView(done, member.displayName, name))
            timings.add(trace.sample(shown))
          } catch (error) {
            if (!(error instanceof CasinoError)) throw error
            trace.outcome = codeOf(error)
            timings.add(trace.sample(await click.notice(refusalText(error, kit.settings()))))
          } finally {
            click.stopTimer()
          }
        },
      },
    },
  }
}
