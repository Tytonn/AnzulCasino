/**
 * The coin flip in the channel: .cf 50 heads (or .flip t 50, the side before
 * or after the bet, as on the site). The coin goes up the moment the member
 * bets, before the casino has answered, and lands on the casino's answer a
 * moment later, as the site's coin does. With no side named it calls the
 * side the member called last, heads at first.
 *
 * The flip's message keeps going: its two buttons flip again at the same
 * bet, calling heads or tails, and the message keeps a tally of its flips.
 * Only the member who flipped can press them.
 */
import { ButtonStyle, MessageFlags } from 'discord.js'

import { parseBetAmount } from '../shared/bet-amount.ts'
import { formatChips } from '../shared/chips.ts'
import { type CoinflipDetail, SIDE_NAMES, type Side } from '../shared/games/coinflip.ts'
import type { PlayResult } from '../shared/rounds.ts'
import { type CallSink, CasinoError, type Member } from './casino.ts'
import { called, splitSide } from './commands.ts'
import type { CoinFace, Motion } from './emojis.ts'
import { codeOf, type Feature, type Kit, refusalText } from './kit.ts'
import { ACCENT, button, container, type Payload, plainName, row, signed, text } from './ui.ts'

type Flip = PlayResult<CoinflipDetail>

/** How long the coin stays in the air at least, so the flip reads as a flip. */
export const SPIN_MS = 900

/** How many of a message's flips its tally shows. */
export const TALLY_SIZE = 10

export const SIDE_WORDS: readonly (readonly [Side, ...string[]])[] = [
  ['heads', 'h', 'head'],
  ['tails', 't', 'tail'],
]

const SIDE_MARKS: Record<Side, string> = { heads: '👑', tails: '⭐' }

/** A flip's message, as it goes: the coin in the air, or landed. */
export interface FlipInput {
  name: string
  ownerId: string
  call: Side
  /** The bet: as typed while the coin is up, the stake once it lands. */
  bet: string
  coin: (face: CoinFace) => string
  /** The coin turning over while it is in the air. */
  moving: (motion: Motion) => string
  /** Null while the coin is in the air. */
  landed: {
    face: Side
    stake: number
    payout: number
    balance: number
    /** This message's flips, oldest first, this one included. */
    tally: readonly { face: Side; net: number }[]
    minBet: number
  } | null
}

/** A button that flips again at the same bet. */
export function flipId(side: Side, bet: number, ownerId: string): string {
  return `cf:${side}:${bet}:${ownerId}`
}

/** Reads a flip button's id back, or null. */
export function parseFlipId(parts: readonly string[]): {
  side: Side
  bet: number
  ownerId: string
} | null {
  const [kind, side, bet, owner] = parts
  if (kind !== 'cf' || parts.length !== 4) return null
  if (side !== 'heads' && side !== 'tails') return null
  if (!bet || !/^\d{1,15}$/.test(bet) || !owner || !/^\d{17,20}$/.test(owner)) return null
  return { side, bet: Number(bet), ownerId: owner }
}

export function flipView(input: FlipInput): Payload {
  const name = plainName(input.name)
  const head = `### Coin flip · ${name}`
  const { landed } = input
  if (!landed) {
    return container(ACCENT.play, [
      text(head),
      text(`## ${input.moving('flip')}`),
      text(`${name} calls **${input.call}** for **${plainName(input.bet)}**… the coin is up.`),
    ])
  }
  const won = landed.face === input.call
  const net = landed.payout - landed.stake
  const result = won
    ? `${name} called **${input.call}** and wins **${formatChips(net)}**.`
    : `${name} called **${input.call}** and loses **${formatChips(landed.stake)}**.`
  const notes = [`Balance ${formatChips(landed.balance)}`]
  if (landed.tally.length > 1) {
    const shown = landed.tally.slice(-TALLY_SIZE)
    const total = landed.tally.reduce((sum, flip) => sum + flip.net, 0)
    notes.push(
      `${shown.map((flip) => SIDE_MARKS[flip.face]).join('')} ${signed(total)} over ${landed.tally.length} flips`,
    )
  }
  const room = landed.balance >= landed.stake && landed.balance >= landed.minBet
  if (!room) notes.push(`too little to flip ${formatChips(landed.stake)} again`)
  const again = (side: Side) =>
    button({
      id: flipId(side, landed.stake, input.ownerId),
      label: `${SIDE_NAMES[side]} · ${formatChips(landed.stake)}`,
      emoji: SIDE_MARKS[side],
      style: side === input.call ? ButtonStyle.Primary : ButtonStyle.Secondary,
      disabled: !room,
    })
  return container(won ? ACCENT.win : ACCENT.loss, [
    text(head),
    text(`## ${input.coin(landed.face)} ${SIDE_NAMES[landed.face]}`),
    text(`${result}\n-# ${notes.join(' · ')}`),
    row([again('heads'), again('tails')]),
  ])
}

export function coinflip(kit: Kit): Feature {
  const { casino, timings } = kit
  /** The side each member called last. */
  const lastCall = new Map<string, Side>()
  /** Each flip message's tally, by message id. */
  const tallies = new Map<string, { face: Side; net: number }[]>()
  /** Flip messages with a flip on its way, so a double click flips once. */
  const busy = new Set<string>()

  function remember(messageId: string, flip: { face: Side; net: number }) {
    const tally = [...(tallies.get(messageId) ?? []), flip]
    tallies.delete(messageId)
    tallies.set(messageId, tally)
    // Only recent messages keep going; the oldest are forgotten first.
    if (tallies.size > 200) tallies.delete(tallies.keys().next().value ?? '')
    return tally
  }

  function flip(member: Member, bet: string, side: Side, key: string, sink: CallSink) {
    return casino.call<Flip>('POST', '/api/coinflip/play', {
      member,
      body: { bet, call: side },
      key,
      sink,
    })
  }

  function landedView(
    member: Member,
    side: Side,
    done: Flip,
    tally: { face: Side; net: number }[],
  ) {
    const face = done.round.detail.face ?? side
    return flipView({
      name: member.displayName,
      ownerId: member.id,
      call: side,
      bet: String(done.round.stake),
      coin: kit.emojis.coin,
      moving: kit.emojis.moving,
      landed: {
        face,
        stake: done.round.stake,
        payout: done.round.payout ?? 0,
        balance: done.wallet.balance,
        tally,
        minBet: kit.settings().minBet,
      },
    })
  }

  return {
    commands: {
      async cf(call) {
        const { message, member, trace } = call
        const split = splitSide(call.args, SIDE_WORDS)
        if (!split.ok) return void (await kit.hint(message, split.error))
        if (!split.rest) {
          const cf = call.called
          await kit.hint(message, `Type a bet after ${cf}, like ${cf} 50 heads or ${cf} t 100.`)
          return
        }
        const parsed = parseBetAmount(split.rest, 0n)
        if (!parsed.ok) return void (await kit.hint(message, parsed.error))
        const { minBet } = kit.settings()
        if (parsed.keyword === null && parsed.amount < BigInt(minBet)) {
          return void (await kit.hint(message, `The smallest bet is ${formatChips(minBet)}.`))
        }
        const side = split.side ?? lastCall.get(member.id) ?? 'heads'
        lastCall.set(member.id, side)

        // The coin goes up at once, while the casino flips it.
        const asked = flip(member, split.rest, side, `dc-${message.id}`, trace)
        asked.catch(() => undefined)
        const up = await kit.reply(
          message,
          flipView({
            name: member.displayName,
            ownerId: member.id,
            call: side,
            bet: split.rest,
            coin: kit.emojis.coin,
            moving: kit.emojis.moving,
            landed: null,
          }),
        )
        try {
          const done = await asked
          await kit.pause(Math.max(0, up.createdTimestamp + SPIN_MS - Date.now()))
          const tally = remember(up.id, {
            face: done.round.detail.face ?? side,
            net: (done.round.payout ?? 0) - done.round.stake,
          })
          const shown = await up.edit(landedView(member, side, done, tally))
          timings.add(trace.sample(up.createdTimestamp, shown.editedTimestamp ?? Date.now()))
        } catch (error) {
          if (!(error instanceof CasinoError)) throw error
          trace.outcome = codeOf(error)
          // The coin comes down without a flip: the reason shows, then goes.
          await up
            .edit(container(ACCENT.even, [text(refusalText(error, kit.settings()))]))
            .catch(() => undefined)
          setTimeout(() => void up.delete().catch(() => undefined), kit.hintMs).unref()
          timings.add(trace.sample(up.createdTimestamp))
        }
      },
    },
    buttons: {
      cf: {
        ownerOf: (parts) => parseFlipId(parts)?.ownerId ?? null,
        notYours: (owner) =>
          `That is <@${owner}>’s coin. Flip your own with ${called(kit.settings(), 'cf')} 50 heads.`,
        async run(call) {
          const { interaction, clicker: member } = call
          const action = parseFlipId(call.parts)
          const messageId = interaction.message.id
          if (!action || busy.has(messageId)) return void (await interaction.deferUpdate())
          busy.add(messageId)
          const trace = call.trace(action.side)
          const before = interaction.message.components.map((c) => c.toJSON())
          lastCall.set(member.id, action.side)
          try {
            const asked = flip(
              member,
              String(action.bet),
              action.side,
              `dc-${interaction.id}`,
              trace,
            )
            asked.catch(() => undefined)
            const answer = await interaction.update({
              ...flipView({
                name: member.displayName,
                ownerId: member.id,
                call: action.side,
                bet: formatChips(action.bet),
                coin: kit.emojis.coin,
                moving: kit.emojis.moving,
                landed: null,
              }),
              withResponse: true,
            })
            const upAt = answer.resource?.message?.editedTimestamp ?? Date.now()
            try {
              const done = await asked
              await kit.pause(Math.max(0, upAt + SPIN_MS - Date.now()))
              const tally = remember(messageId, {
                face: done.round.detail.face ?? action.side,
                net: (done.round.payout ?? 0) - done.round.stake,
              })
              const shown = await interaction.editReply(
                landedView(member, action.side, done, tally),
              )
              timings.add(trace.sample(upAt, shown.editedTimestamp ?? Date.now()))
            } catch (error) {
              if (!(error instanceof CasinoError)) throw error
              trace.outcome = codeOf(error)
              // The coin comes back down as it was, and only the member hears why.
              await interaction
                .editReply({ flags: MessageFlags.IsComponentsV2, components: before as never })
                .catch(() => undefined)
              const sent = await interaction
                .followUp({
                  content: refusalText(error, kit.settings()),
                  flags: MessageFlags.Ephemeral,
                })
                .catch(() => null)
              timings.add(trace.sample(sent?.createdTimestamp ?? Date.now()))
            }
          } finally {
            busy.delete(messageId)
          }
        },
      },
    },
  }
}
