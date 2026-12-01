/**
 * Blackjack as the bot posts it: the table, a hand's pictures as the dealer's
 * cards turn, and the buttons that play it. Pure functions from what the
 * casino answered to a message, so the unit tests read them directly.
 *
 * Cards are the bot's own emojis (bot/emojis.ts), on heading lines so they
 * show larger.
 */
import { ButtonStyle, ComponentType, type APIComponentInContainer } from 'discord.js'

import { formatChips } from '../shared/chips.ts'
import {
  type BlackjackDetail,
  type Card,
  handTotal,
  isBust,
  isNatural,
  legalMoves,
  MOVE_NAMES,
  type Move,
  slowHitFor,
  summarize,
  totalLabel,
} from '../shared/games/blackjack.ts'
import type { RoundView } from '../shared/rounds.ts'
import { markAsText } from './emojis.ts'
import { ACCENT, container, divider, type Payload, plainName, row, text } from './ui.ts'

/** How a card is drawn: its emoji, or text when the emoji is missing. */
export type CardText = (card: Card | 'back') => string

// ---------------------------------------------------------------- blackjack

/** What a button does, packed into its custom id (at most 100 characters). */
export type ButtonAction =
  | { kind: 'move'; move: Move; roundId: number; steps: number; ownerId: string }
  | { kind: 'again'; bet: number; ownerId: string }

export function buttonId(action: ButtonAction): string {
  return action.kind === 'move'
    ? `bj:${action.move}:${action.roundId}:${action.steps}:${action.ownerId}`
    : `bj:again:${action.bet}:${action.ownerId}`
}

const MOVE_IDS = new Set<string>(['hit', 'stand', 'double', 'split'])

/** Reads a button's custom id back, or null for one that is not the bot's. */
export function parseButtonId(id: string): ButtonAction | null {
  const parts = id.split(':')
  if (parts[0] !== 'bj') return null
  const whole = (s: string | undefined) => (s && /^\d{1,15}$/.test(s) ? Number(s) : null)
  const owner = parts.at(-1) ?? ''
  if (!/^\d{17,20}$/.test(owner)) return null
  if (parts[1] === 'again' && parts.length === 4) {
    const bet = whole(parts[2])
    return bet === null ? null : { kind: 'again', bet, ownerId: owner }
  }
  if (parts.length === 5 && MOVE_IDS.has(parts[1] ?? '')) {
    const roundId = whole(parts[2])
    const steps = whole(parts[3])
    if (roundId === null || steps === null) return null
    return { kind: 'move', move: parts[1] as Move, roundId, steps, ownerId: owner }
  }
  return null
}

/**
 * One picture of the table while a hand plays out. A finished hand shows in
 * several, a pause apart, the way the site turns the dealer's cards: the
 * table as the click left it, the hole card turned, each card the dealer
 * draws, then the result.
 */
export interface Frame {
  /** The dealer's cards face up; with only the first, the hole card lies face down beside it. */
  dealerShown: number
  /** The newest card of the hand just played lies face down (a big bet's slow reveal). */
  playerCardDown: boolean
  /** The last picture: the result, or the buttons for the next move. */
  final: boolean
  /** How long this picture stays before the next one, in milliseconds. */
  pauseMs: number
}

/** The pauses between pictures, in milliseconds. */
export const PAUSE = {
  /** A hand that ends at the deal (a blackjack): time to see the cards first. */
  deal: 900,
  hole: 700,
  /** A big bet's hole card waits longer, as on the site. */
  slowHole: 1300,
  draw: 650,
  /** A big bet's risky card stays face down this long. */
  slowCard: 1100,
} as const

/** The hand the last hit or double went to, if the site would turn its new card slowly. */
function slowCardHand(detail: BlackjackDetail, move: Move | 'deal'): number | null {
  if (move !== 'hit' && move !== 'double') return null
  const last = detail.moves.at(-1)
  const hand = last && detail.hands[last.hand]
  if (!last || !hand || hand.cards.length < 3) return null
  return slowHitFor(detail, { cards: hand.cards.slice(0, -1) }) ? last.hand : null
}

/**
 * Whether the hole card turns slowly: a big bet with a hand still waiting on
 * it, as on the site. A hand that has bust or has a blackjack is not waiting.
 */
function slowHole(detail: BlackjackDetail): boolean {
  return (
    detail.slowReveal &&
    detail.hands.some((hand) => !isBust(hand.cards) && !isNatural(detail, hand))
  )
}

/** The pictures to show for a round after a deal or a move, in order. */
export function framesFor(round: RoundView<BlackjackDetail>, move: Move | 'deal'): Frame[] {
  const { detail } = round
  const frames: Frame[] = []
  if (slowCardHand(detail, move) !== null) {
    frames.push({ dealerShown: 1, playerCardDown: true, final: false, pauseMs: PAUSE.slowCard })
  }
  const dealt = detail.dealer.length
  if (round.status === 'open' || dealt < 2) {
    frames.push({ dealerShown: dealt, playerCardDown: false, final: true, pauseMs: 0 })
    return frames
  }
  const first = move === 'deal' ? PAUSE.deal : slowHole(detail) ? PAUSE.slowHole : PAUSE.hole
  frames.push({ dealerShown: 1, playerCardDown: false, final: false, pauseMs: first })
  for (let shown = 2; shown < dealt; shown++) {
    frames.push({ dealerShown: shown, playerCardDown: false, final: false, pauseMs: PAUSE.draw })
  }
  frames.push({ dealerShown: dealt, playerCardDown: false, final: true, pauseMs: 0 })
  return frames
}

export interface TableInput {
  round: RoundView<BlackjackDetail>
  /** The player's balance after this step. */
  balance: number
  /** The player's name as Discord shows it. */
  name: string
  /** The player's Discord id, so only they can press the buttons. */
  ownerId: string
  cards: CardText
  /** Blackjack's mark for the heading: the bot's picture of two cards, or 🃏. */
  mark?: string
  /** The smallest bet, for whether Deal again can be pressed. */
  minBet: number
  /** The work command as typed, for a balance too low to deal again: ".work". */
  work?: string
  /** Which picture of the hand to draw; the whole round when left out. */
  frame?: Frame
  /** A line above the table, such as why it was posted again. */
  note?: string
  /** The move just made, for the slow reveal of its card. */
  move?: Move | 'deal'
}

function cardLine(cards: readonly (Card | 'back')[], draw: CardText): string {
  return `## ${cards.map(draw).join(' ')}`
}

/** A total in bold, with what it means: "**21** blackjack", "**24** bust", "**7/17**". */
function totalText(cards: readonly Card[], natural = false): string {
  if (cards.length === 0) return ''
  const { total } = handTotal(cards)
  if (natural) return '**21** · blackjack'
  if (total > 21) return `**${total}** · bust`
  return `**${totalLabel(cards)}**`
}

/** The result in words, from the player's side: "**20 beats 18.** Tyton wins **100**." */
function resultLine(round: RoundView<BlackjackDetail>, name: string): string {
  const payout = round.payout ?? 0
  const net = payout - round.stake
  const what = `**${summarize(round.detail)}.**`
  if (net > 0) return `${what} ${name} wins **${formatChips(net)}**.`
  if (net < 0) return `${what} ${name} loses **${formatChips(-net)}**.`
  return `${what} ${name} gets the **${formatChips(round.stake)}** back.`
}

function accentFor(round: RoundView<BlackjackDetail>): number {
  if (round.status === 'open') return ACCENT.play
  const net = (round.payout ?? 0) - round.stake
  return net > 0 ? ACCENT.win : net < 0 ? ACCENT.loss : ACCENT.even
}

/** The table: the dealer, the player's hand or hands, the result, and the buttons. */
export function tableView(input: TableInput): Payload {
  const { round, cards: draw } = input
  const { detail } = round
  const name = plainName(input.name)
  const frame = input.frame ?? framesFor(round, input.move ?? 'deal').at(-1)
  if (!frame) throw new Error('A table needs a frame')
  const settledNow = frame.final && round.status !== 'open'
  const parts: APIComponentInContainer[] = []

  const mark = input.mark ?? markAsText('cards')
  parts.push(text(`### ${mark} Blackjack · ${name}${input.note ? `\n-# ${input.note}` : ''}`))

  const shown = detail.dealer.slice(0, Math.max(1, frame.dealerShown))
  const dealerCards: (Card | 'back')[] = shown.length < 2 ? [...shown, 'back'] : shown
  const peek = detail.peeked && round.status === 'open' ? ' · checked, no blackjack' : ''
  parts.push(text(`Dealer ${totalText(shown)}${peek}\n${cardLine(dealerCards, draw)}`))

  const slowHand = frame.playerCardDown ? slowCardHand(detail, input.move ?? 'deal') : null
  const split = detail.hands.length > 1
  detail.hands.forEach((hand, index) => {
    const down = slowHand === index
    const visible = down ? hand.cards.slice(0, -1) : hand.cards
    const label = split ? `Hand ${index + 1}` : name
    const active = round.status === 'open' && frame.final && split && detail.active === index
    const extras = [
      hand.doubled ? 'doubled' : '',
      split ? `${formatChips(hand.stake)} on it` : '',
      active ? 'your move' : '',
    ].filter(Boolean)
    const natural = !down && isNatural(detail, hand)
    const total = totalText(visible, natural)
    const head = [`${label} ${total}`.trim(), ...extras].join(' · ')
    parts.push(text(`${head}\n${cardLine(down ? [...visible, 'back'] : visible, draw)}`))
  })

  parts.push(divider)

  if (settledNow) {
    const room = input.balance >= input.minBet && input.balance >= detail.bet
    const lines = [resultLine(round, name)]
    lines.push(
      room
        ? `-# Balance ${formatChips(input.balance)}`
        : `-# Balance ${formatChips(input.balance)} · not enough for another ${formatChips(detail.bet)}. ${input.work ?? '.work'} earns more.`,
    )
    parts.push(text(lines.join('\n')))
    parts.push(
      row([
        {
          type: ComponentType.Button,
          style: ButtonStyle.Success,
          label: `Deal again · ${formatChips(detail.bet)}`,
          custom_id: buttonId({ kind: 'again', bet: detail.bet, ownerId: input.ownerId }),
          disabled: !room,
        },
      ]),
    )
    return container(accentFor(round), parts)
  }

  const allIn = round.allIn ? ' · **all in**' : ''
  // Until the last picture, the balance is as the bet left it: a payout in it
  // would give the result away while the dealer's cards are still turning.
  const left = frame.final ? input.balance : input.balance - (round.payout ?? 0)
  const footer = `-# Bet ${formatChips(round.stake)}${allIn} · ${formatChips(left)} left`
  if (!frame.final) {
    const waiting = frame.playerCardDown ? 'The card turns over…' : 'Dealer’s turn…'
    parts.push(text(`${waiting}\n${footer}`))
    return container(ACCENT.play, parts)
  }

  parts.push(text(footer))
  const moves = legalMoves(detail)
  if (moves.length > 0) {
    parts.push(
      row(
        moves.map((move) => ({
          type: ComponentType.Button,
          style: move === 'hit' ? ButtonStyle.Primary : ButtonStyle.Secondary,
          label: MOVE_NAMES[move],
          custom_id: buttonId({
            kind: 'move',
            move,
            roundId: round.id,
            steps: round.steps,
            ownerId: input.ownerId,
          }),
          // A double or a split puts the bet down again.
          disabled: (move === 'double' || move === 'split') && input.balance < detail.bet,
        })),
      ),
    )
  }
  return container(ACCENT.play, parts)
}
