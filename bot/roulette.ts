/**
 * Roulette in the channel (spec: Games > Roulette): one wheel for everyone,
 * one round open at a time, on one card. .rl 50 red bets on the open round,
 * or opens one, and its card goes up under the bet; every bet after it joins
 * the round, moves its close back a little and updates the card. The card's
 * buttons bet too: Red, Black, Odd and Even ask how much, and Other bet
 * takes anything .rl takes. Anyone with the role can bet.
 *
 * The bot keeps the round's clock: at the close it asks the casino to draw
 * (POST /api/roulette/settle), in the name of the round's latest bettor, and
 * the card shows the ball rolling, then the number and everyone's result,
 * winners first. Players on the site bet on the same round; the casino
 * settles a round left behind on its next request, so a restart of the bot
 * never strands one.
 */
import {
  type APIContainerComponent,
  ButtonStyle,
  ComponentType,
  type Message,
  MessageFlags,
  TextInputStyle,
} from 'discord.js'

import { formatChips } from '../shared/chips.ts'
import {
  COLOR_NAMES,
  parseQuickBet,
  pocketColor,
  type RouletteBetResult,
  type RouletteTable,
  type SettleResponse,
  spotById,
  tableNumber,
  tablePlayers,
  tableTotal,
} from '../shared/games/roulette.ts'
import { CasinoError, type Member } from './casino.ts'
import { called } from './commands.ts'
import type { Emojis } from './emojis.ts'
import { codeOf, type Feature, type Kit, refusalText } from './kit.ts'
import type { Trace } from './timing.ts'
import {
  ACCENT,
  button,
  container,
  divider,
  type Payload,
  plainName,
  relativeTime,
  row,
  signed,
  text,
  withoutButtons,
} from './ui.ts'

/** The pockets' colors on the site (src/theme/games/roulette.css); black lifted to show on Discord. */
export const POCKET_ACCENT = { red: 0xc22a3e, black: 0x39415a, green: 0x139158 } as const

/** How long after the close the bot asks for the draw: the casino's clock decides, not the bot's. */
export const CLOSE_SLACK_MS = 400
/** How long the ball rolls on the card before the number shows. */
export const ROLL_MS = 1500
/**
 * A card more messages than this up the channel goes up again under the
 * next bet, at most once every REPOST_EVERY_MS (bot/kit.ts).
 */
export const REPOST_AFTER = 4

/** The spots the card's quick buttons bet on, and Other bet. */
const QUICK = [
  { spot: 'red', label: 'Red', emoji: '🔴' },
  { spot: 'black', label: 'Black', emoji: '⚫' },
  { spot: 'odd', label: 'Odd' },
  { spot: 'even', label: 'Even' },
] as const

/** One typed bet, its amount as typed. */
export interface TypedBet {
  amount: string
  spot: string
}

/**
 * Reads what follows .rl, as the site's message box does
 * (src/games/roulette/typed.ts): "<amount> <space>", several split by
 * commas, and a place without an amount takes the one before it.
 */
export function readBets(
  args: string,
  calledAs: string,
): { ok: true; bets: TypedBet[] } | { ok: false; error: string } {
  if (!args.trim()) {
    return {
      ok: false,
      error: `Type a bet and a place after ${calledAs}, like ${calledAs} 50 red.`,
    }
  }
  const parsed = parseQuickBet(args)
  if (!parsed.ok) return parsed
  if ('amount' in parsed) {
    return {
      ok: false,
      error: `Say where it goes, like ${calledAs} ${parsed.amount.toLowerCase()} red.`,
    }
  }
  const bets: TypedBet[] = []
  let amount: string | null = null
  for (const bet of parsed.bets) {
    amount = bet.amount ?? amount
    if (amount === null) {
      const name = spotById(bet.spot).name
      return { ok: false, error: `Say how much goes on ${name}, like ${calledAs} 50 ${bet.spot}.` }
    }
    bets.push({ amount, spot: bet.spot })
  }
  return { ok: true, bets }
}

/** How many of one player's bets, or wins, a card names; the rest are counted. */
const NAMED_MOST = 4
/** How many players a card lists, so a crowded wheel still fits in one message. */
const PLAYERS_MOST = 20

/** The first few of a list, then how many more. */
function firstFew(items: readonly string[]): string[] {
  if (items.length <= NAMED_MOST) return [...items]
  return [...items.slice(0, NAMED_MOST), `and ${items.length - NAMED_MOST} more`]
}

/** "50 on Red · 25 on 17". */
function betsLine(bets: readonly { spot: string; amount: number }[]): string {
  return firstFew(bets.map((b) => `${formatChips(b.amount)} on ${spotById(b.spot).name}`)).join(
    ' · ',
  )
}

/** One line a player, the first twenty, then how many more. */
function playerLines(lines: readonly string[]): string {
  if (lines.length <= PLAYERS_MOST) return lines.join('\n')
  const more = lines.length - PLAYERS_MOST
  return `${lines.slice(0, PLAYERS_MOST).join('\n')}\n-# and ${more === 1 ? '1 more player' : `${more} more players`}`
}

export type SpinPhase = 'betting' | 'rolling' | 'drawn'

export interface SpinViewInput {
  table: RouletteTable
  phase: SpinPhase
  /** Each player's name, by player id. */
  names: ReadonlyMap<string, string>
  emojis: Emojis
}

/** A quick bet's button: the round and the spot, or `any` for Other bet. */
export function quickId(spinId: number, spot: string): string {
  return `rl:${spinId}:${spot}`
}

/** The round's card: the bets while it is open, then the ball, then the number and the results. */
export function spinView(input: SpinViewInput): Payload {
  const { table, names } = input
  const nameOf = (userId: string) => plainName(names.get(userId) ?? 'A player')
  const head = `### ${input.emojis.mark('wheel')} Roulette · Round ${table.roundNo}`
  const total = tableTotal(table)
  const number = tableNumber(table)

  if (input.phase === 'drawn' && number !== null) {
    const players = tablePlayers(table)
    const paid = table.rounds.reduce((sum, round) => sum + (round.payout ?? 0), 0)
    const lines = players.map((p) => {
      const net = p.net ?? 0
      const wins = firstFew(p.round.detail.wins.map((spot) => spotById(spot).name))
      const won = wins.length > 0 ? ` · won on ${wins.join(', ')}` : ''
      return `**${nameOf(p.userId)}** ${signed(net)}${won}`
    })
    return container(POCKET_ACCENT[pocketColor(number)], [
      text(head),
      // The ball shows the number; the word says its color for anyone who cannot see it.
      text(`## ${input.emojis.pocket(number)} ${COLOR_NAMES[pocketColor(number)]}`),
      divider,
      text(playerLines(lines) || 'Nobody bet on this round.'),
      text(`-# ${formatChips(total)} bet · ${formatChips(paid)} paid back`),
    ])
  }

  const bets =
    playerLines(
      table.rounds.map((round) => `**${nameOf(round.userId)}** ${betsLine(round.detail.bets)}`),
    ) || 'No bets yet.'
  const players = table.rounds.length
  const footer = `-# ${formatChips(total)} on the table · ${players === 1 ? '1 player' : `${players} players`}`
  if (input.phase === 'rolling') {
    return container(ACCENT.play, [
      text(`${head}\n-# No more bets. The ball is rolling…`),
      text(`## ${input.emojis.moving('roll')}`),
      divider,
      text(bets),
      text(footer),
    ])
  }
  return container(ACCENT.play, [
    text(
      `${head}\n-# Bets close ${relativeTime(table.closesAt)}. Each new bet moves it back a little.`,
    ),
    divider,
    text(bets),
    text(footer),
    row([
      ...QUICK.map((q) =>
        button({
          id: quickId(table.id, q.spot),
          label: q.label,
          ...('emoji' in q ? { emoji: q.emoji } : {}),
        }),
      ),
      button({
        id: quickId(table.id, 'any'),
        label: 'Other bet',
        emoji: '🎯',
        style: ButtonStyle.Primary,
      }),
    ]),
  ])
}

/** The form a quick bet button opens: how much, or for Other bet, the bet itself. */
export function betModal(spinId: number, roundNo: number | null, spot: string, amount: string) {
  const any = spot === 'any'
  const name = any ? null : spotById(spot).name
  const round = roundNo === null ? 'roulette' : `round ${roundNo}`
  return {
    custom_id: `rlm:${spinId}:${spot}`,
    title: any ? `Bet on ${round}` : `Bet on ${name}`,
    components: [
      {
        type: ComponentType.Label as const,
        label: any ? 'Your bet' : 'How much?',
        description: any
          ? 'An amount and a place, like 50 17 or 25 1st12. Split several with commas.'
          : `50, 2.5k, half or all. It goes on ${name}.`,
        component: {
          type: ComponentType.TextInput as const,
          custom_id: 'bet',
          style: TextInputStyle.Short,
          required: true,
          max_length: 100,
          ...(any ? { placeholder: `${amount} 17` } : { value: amount }),
        },
      },
    ],
  }
}

/** A round on the wheel as the bot follows it. */
interface Spin {
  id: number
  table: RouletteTable
  /** Its card in the channel, once posted. */
  card: Promise<Message | null> | null
  cardId: string | null
  /** When its card last went up. */
  postedAt: number
  /** Messages in the channel since its card went up. */
  after: number
  timer: { cancel(): void } | null
  /** The member whose name settles it: its latest bettor through the bot. */
  settler: Member
  settling: boolean
  over: boolean
  /** Settle requests made, for each one's own key. */
  asks: number
  /** What the card shows: the bets, then the ball rolling, then the number. It never goes back. */
  phase: SpinPhase
  /** Updates asked for while one is on its way: the next shows them all at once. */
  waiting: Waiting[]
  /** An update of the card is on its way. */
  showing: boolean
}

/** An ask to bring a spin's card up to date. */
interface Waiting {
  /** The member it is asked for: the players' names are looked up in their name. */
  member: Member
  /** A bet's message, where a new card goes up when the card is buried or gone. */
  under: Message | null
  done: (at: number | null) => void
}

const PHASES: readonly SpinPhase[] = ['betting', 'rolling', 'drawn']

export function roulette(kit: Kit): Feature {
  const { casino, timings } = kit
  const spins = new Map<number, Spin>()
  /** What each member last bet on a spot, for the form's first guess. */
  const lastAmount = new Map<string, string>()

  function remember(spin: Spin) {
    spins.set(spin.id, spin)
    while (spins.size > 8) {
      const oldest = spins.keys().next().value
      if (oldest === undefined) break
      spins.delete(oldest)
    }
  }

  /** The spin the bot follows for a round, made the first time it hears of it. */
  function track(table: RouletteTable, member: Member): Spin {
    const known = spins.get(table.id)
    if (known) return known
    const spin: Spin = {
      id: table.id,
      table,
      card: null,
      cardId: null,
      postedAt: 0,
      after: 0,
      timer: null,
      settler: member,
      settling: false,
      over: false,
      asks: 0,
      phase: 'betting',
      waiting: [],
      showing: false,
    }
    remember(spin)
    return spin
  }

  /** The newer of two views of a spin. */
  function newer(a: RouletteTable, b: RouletteTable): RouletteTable {
    return b.version >= a.version ? b : a
  }

  async function payload(spin: Spin, member: Member, phase: SpinPhase): Promise<Payload> {
    const names = await kit.players.names(
      member,
      spin.table.rounds.map((round) => round.userId),
    )
    return spinView({ table: spin.table, phase, names, emojis: kit.emojis })
  }

  /** Edits the card, if it is up. Never throws: a card that cannot be edited stays as it was. */
  async function editCard(spin: Spin, shown: Payload): Promise<number | null> {
    const card = await spin.card?.catch(() => null)
    if (!card) return null
    try {
      const edited = await card.edit(shown)
      return edited.editedTimestamp ?? Date.now()
    } catch (error) {
      console.error('[roulette] could not update the card', error)
      return null
    }
  }

  /** Puts a new card up under a bet, and takes the old one down. */
  async function repost(spin: Spin, shown: Payload, under: Message): Promise<number> {
    const old = spin.card
    const posting = kit.reply(under, shown)
    spin.card = posting.then(
      (message) => message,
      () => null,
    )
    const message = await posting
    spin.cardId = message.id
    spin.postedAt = Date.now()
    spin.after = 0
    if (old) void old.then((card) => card?.delete().catch(() => undefined))
    return message.createdTimestamp
  }

  /**
   * Brings the card up to date: edited where it is, or put up again under
   * the bet when the channel has buried it or it is gone. Updates go one at
   * a time, each drawn from the spin as it stands when it goes, so the asks
   * that pile up while one is on its way (a rush of bets before the close)
   * become one edit, and Discord's edit limit is spent once for them all.
   * Resolves with when Discord showed it, or null when it could not.
   */
  function show(
    spin: Spin,
    member: Member,
    under: Message | null,
    phase: SpinPhase = spin.phase,
  ): Promise<number | null> {
    if (PHASES.indexOf(phase) > PHASES.indexOf(spin.phase)) spin.phase = phase
    return new Promise((done) => {
      spin.waiting.push({ member, under, done })
      if (!spin.showing) void drain(spin)
    })
  }

  async function drain(spin: Spin): Promise<void> {
    spin.showing = true
    while (spin.waiting.length > 0) {
      const batch = spin.waiting.splice(0)
      const last = batch[batch.length - 1]!
      const under = batch.findLast((ask) => ask.under !== null)?.under ?? null
      let at: number | null = null
      try {
        const shown = await payload(spin, last.member, spin.phase)
        // A card the channel has buried goes up again under the bet, if it has not just
        // gone up; without a bet, it is edited where it is.
        const buried =
          under !== null &&
          spin.after > REPOST_AFTER &&
          Date.now() - spin.postedAt >= kit.repostEveryMs
        if (spin.card && !buried) at = await editCard(spin, shown)
        if (at === null && under) at = await repost(spin, shown, under)
      } catch (error) {
        console.error(`[roulette] could not show round ${spin.table.roundNo}`, error)
      }
      for (const ask of batch) ask.done(at)
    }
    spin.showing = false
  }

  function schedule(spin: Spin) {
    spin.timer?.cancel()
    const wait = Math.max(0, Date.parse(spin.table.closesAt) - Date.now()) + CLOSE_SLACK_MS
    spin.timer = kit.later(wait, () => void settle(spin))
  }

  /** Asks the casino to draw the spin; a later bet may have moved its close. */
  async function settle(spin: Spin, attempt = 1): Promise<void> {
    if (spin.over || spin.settling) return
    spin.settling = true
    spin.timer = null
    try {
      spin.asks += 1
      const done = await casino.call<SettleResponse>('POST', '/api/roulette/settle', {
        member: spin.settler,
        body: { table: spin.id },
        key: `dc-rl-${spin.id}-${spin.asks}`,
      })
      spin.table = newer(spin.table, done.table)
      if (done.state === 'open') {
        spin.settling = false
        schedule(spin)
        await show(spin, spin.settler, null)
        return
      }
      spin.over = true
      spin.settling = false
      await show(spin, spin.settler, null, 'rolling')
      await kit.pause(ROLL_MS)
      await show(spin, spin.settler, null, 'drawn')
    } catch (error) {
      spin.settling = false
      console.error(`[roulette] could not settle round ${spin.table.roundNo}`, error)
      // The casino settles it on its next request anyway; the card catches up when asked again.
      if (!spin.over && attempt < 3) {
        spin.timer = kit.later(2000 * attempt, () => void settle(spin, attempt + 1))
      }
    }
  }

  /**
   * Takes the casino's answer to a bet: the spin it went on, posted under
   * `under` when its card is new or has slipped up the channel, else updated
   * where it is. An older spin the bet closed shows its result.
   */
  async function afterBet(
    answer: RouletteBetResult,
    member: Member,
    under: Message,
  ): Promise<number> {
    for (const old of spins.values()) {
      if (old.id !== answer.table.id && !old.over) {
        old.timer?.cancel()
        void settle(old)
      }
    }
    const spin = track(answer.table, member)
    spin.table = newer(spin.table, answer.table)
    spin.settler = member
    if (!spin.over) schedule(spin)
    return (await show(spin, member, under)) ?? Date.now()
  }

  async function bet(member: Member, bets: TypedBet[], key: string, trace: Trace) {
    const answer = await casino.call<RouletteBetResult>('POST', '/api/roulette/bet', {
      member,
      body: { bets: bets.map((b) => ({ spot: b.spot, bet: b.amount })) },
      key,
      sink: trace,
    })
    const last = bets.at(-1)
    if (last) lastAmount.set(member.id, last.amount)
    return answer
  }

  return {
    seen(message) {
      for (const spin of spins.values()) {
        if (spin.cardId && BigInt(message.id) > BigInt(spin.cardId)) spin.after += 1
      }
    },
    commands: {
      async rl(call) {
        const { message, member, trace } = call
        const read = readBets(call.args, call.called)
        if (!read.ok) return void (await kit.hint(message, read.error))
        try {
          const answer = await bet(member, read.bets, `dc-${message.id}`, trace)
          timings.add(trace.sample(await afterBet(answer, member, message)))
        } catch (error) {
          if (!(error instanceof CasinoError)) throw error
          trace.outcome = codeOf(error)
          timings.add(trace.sample(await kit.hint(message, refusalText(error, kit.settings()))))
        }
      },
    },
    buttons: {
      rl: {
        async run(call) {
          const { interaction, clicker: member, parts } = call
          const spinId = Number(parts[1])
          const spot = parts[2] ?? ''
          const spin = spins.get(spinId)
          if (
            !Number.isSafeInteger(spinId) ||
            !(spot === 'any' || QUICK.some((q) => q.spot === spot))
          ) {
            return void (await interaction.deferUpdate())
          }
          if (spin?.over) {
            await interaction.reply({
              content: `That round is over. Bet on the next with ${called(kit.settings(), 'rl')} 50 red.`,
              flags: MessageFlags.Ephemeral,
            })
            return
          }
          const amount = lastAmount.get(member.id) ?? String(kit.settings().minBet)
          await interaction.showModal(
            betModal(spinId, spin?.table.roundNo ?? null, spot, amount) as Parameters<
              typeof interaction.showModal
            >[0],
          )
        },
      },
    },
    modals: {
      rlm: {
        async run(call) {
          const { interaction, clicker: member, parts } = call
          const spinId = Number(parts[1])
          const spot = parts[2] ?? ''
          const typed = interaction.fields.getTextInputValue('bet').trim()
          const trace = call.trace('bet')
          const read =
            spot === 'any'
              ? readBets(typed, called(kit.settings(), 'rl'))
              : typed
                ? { ok: true as const, bets: [{ amount: typed, spot }] }
                : { ok: false as const, error: 'Type how much to bet.' }
          if (!read.ok) {
            await interaction.reply({ content: read.error, flags: MessageFlags.Ephemeral })
            return
          }
          // The form's answer can take longer than Discord waits: say so at once.
          await interaction.deferUpdate()
          try {
            const answer = await bet(member, read.bets, `dc-${interaction.id}`, trace)
            const card = interaction.message
            const known = spins.has(spinId)
            if (!known && answer.table.id === spinId && card) {
              // The bot restarted since this card went up, and its round is still
              // open: the card is the round's again, and the bot keeps its clock.
              const adopted = track(answer.table, member)
              adopted.card = Promise.resolve(card)
              adopted.cardId = card.id
            }
            const spin = spins.get(answer.table.id)
            if (spin && spin.id === spinId && spin.card) {
              spin.table = newer(spin.table, answer.table)
              spin.settler = member
              if (!spin.over) schedule(spin)
              // The card the member bet from is in view: it is edited where it is.
              const at = await show(spin, member, null)
              timings.add(trace.sample(at ?? Date.now()))
              return
            }
            // The round on the card had closed: the bet opened the next one.
            if (!card) throw new Error('A bet from a form with no card')
            if (!known) {
              // A card from before a restart, for a round the casino has since
              // drawn: its buttons go, so nobody bets on it again.
              const before = card.components
                .map((component) => component.toJSON())
                .filter(
                  (json): json is APIContainerComponent => json.type === ComponentType.Container,
                )
              void card.edit(withoutButtons(before)).catch(() => undefined)
            }
            timings.add(trace.sample(await afterBet(answer, member, card)))
          } catch (error) {
            if (!(error instanceof CasinoError)) throw error
            trace.outcome = codeOf(error)
            const sent = await interaction
              .followUp({
                content: refusalText(error, kit.settings()),
                flags: MessageFlags.Ephemeral,
              })
              .catch(() => null)
            timings.add(trace.sample(sent?.createdTimestamp ?? Date.now()))
          }
        },
      },
    },
  }
}
