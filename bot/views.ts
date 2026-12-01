/**
 * What the bot posts, as Discord's Components V2: a container with a colored
 * bar, text, a divider and buttons. Pure functions from what the casino
 * answered to a message, so the unit tests read them directly.
 *
 * Cards are the bot's own emojis (bot/cards.ts), on heading lines so they
 * show larger. Names are escaped, so a name like **x** stays a name, and
 * the client sends every message without mentions (bot/main.ts).
 */
import {
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
  type APIComponentInContainer,
  type APIContainerComponent,
  ButtonStyle,
  ComponentType,
  escapeMarkdown,
  MessageFlags,
  SeparatorSpacingSize,
} from 'discord.js'

import { retellLine } from '../shared/chat.ts'
import { chipCount, formatChips } from '../shared/chips.ts'
import type { DiscordBalance } from '../shared/features/discord.ts'
import type { IncomeResult } from '../shared/features/economy.ts'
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
import { isTier, TIER_LABELS } from '../shared/tiers.ts'

/** The site's colors (src/theme/midnight.css): the accent, gold for wins, red for losses, muted. */
export const ACCENT = { play: 0x7c6cff, win: 0xf5c542, loss: 0xff5263, even: 0xa0a8b8 } as const

/** A message the bot sends or edits: one container, flagged as Components V2. */
export interface Payload {
  flags: MessageFlags.IsComponentsV2
  components: APIContainerComponent[]
}

/** How a card is drawn: its emoji, or text when the emoji is missing. */
export type CardText = (card: Card | 'back') => string

/** A name as Discord shows it, with nothing in it read as Markdown. */
export function plainName(name: string): string {
  return escapeMarkdown(name, {
    bulletedList: true,
    heading: true,
    maskedLink: true,
    numberedList: true,
  })
    .replace(/[<>@]/g, (c) => `\\${c}`)
    .replace(/^-#/, '\\-#')
}

/** 1st, 2nd, 3rd, 11th. */
export function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`
}

/** A time Discord counts down live in every reader's own time zone: "in 4 minutes". */
export function relativeTime(iso: string): string {
  return `<t:${Math.ceil(Date.parse(iso) / 1000)}:R>`
}

const text = (content: string): APIComponentInContainer => ({
  type: ComponentType.TextDisplay,
  content,
})

const divider: APIComponentInContainer = {
  type: ComponentType.Separator,
  divider: true,
  spacing: SeparatorSpacingSize.Small,
}

function container(accent: number, components: APIComponentInContainer[]): Payload {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [{ type: ComponentType.Container, accent_color: accent, components }],
  }
}

function row(
  buttons: APIButtonComponentWithCustomId[],
): APIActionRowComponent<APIButtonComponentWithCustomId> {
  return { type: ComponentType.ActionRow, components: buttons }
}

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
  /** The smallest bet, for whether Deal again can be pressed. */
  minBet: number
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

  parts.push(text(`### Blackjack · ${name}${input.note ? `\n-# ${input.note}` : ''}`))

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
        : `-# Balance ${formatChips(input.balance)} · not enough for another ${formatChips(detail.bet)}. .work earns more.`,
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

/** The same message with its buttons taken off, such as an old hand once Deal again is pressed. */
export function withoutButtons(components: readonly APIContainerComponent[]): Payload {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: components.map((c) => ({
      ...c,
      components: c.components.filter((part) => part.type !== ComponentType.ActionRow),
    })),
  }
}

// ---------------------------------------------------------------- work and balance

/** A work result as the room reads it: "**Tyton** parked cars for the high rollers. **+4**". */
export function workView(result: IncomeResult, balance: number, name: string): Payload {
  const marker = '\u0001'
  const told = retellLine(result.line, marker)
  const bold = `**${plainName(name)}**`
  const line = told.includes(marker)
    ? told.split(marker).join(bold)
    : `${bold} · ${escapeMarkdown(result.line)}`
  return container(ACCENT.win, [
    text(`${line} **+${formatChips(result.amount)}**`),
    text(`-# Work again ${relativeTime(result.readyAt)} · Balance ${formatChips(balance)}`),
  ])
}

/** .bal: the wallet, the vault, the rank bought and the place on the leaderboard. */
export function balanceView(view: DiscordBalance): Payload {
  const tier = isTier(view.tier) ? TIER_LABELS[view.tier] : view.tier
  const season = view.season.over
    ? `${plainName(view.season.name)} has ended`
    : `${plainName(view.season.name)} ends ${relativeTime(view.season.endsAt)}`
  return container(ACCENT.win, [
    text(`**${plainName(view.displayName)}** has **${chipCount(view.balance)}**`),
    text(
      `-# Vault ${formatChips(view.vault)} · ${tier} rank · ${ordinal(view.place)} of ${view.players} · ${season}`,
    ),
  ])
}

/** .help, in plain text. */
export function helpText(prefix: string, minBet: number): string {
  return [
    '**Anzul Casino** plays here:',
    `\`${prefix}bj 100\` deals a hand of blackjack for 100 chips. Bets can be \`half\`, \`all\` or \`2.5k\`, from ${chipCount(minBet)}.`,
    `\`${prefix}work\` earns a few chips, then waits out its cooldown.`,
    `\`${prefix}bal\` shows your chips, vault, rank and place.`,
  ].join('\n')
}
