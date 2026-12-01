/**
 * One look across every card the bot posts (bot/ui.ts, ICONS): each leads
 * with its mark, in a heading or at the start of its first line; each takes
 * its bar's color from the site's palette; and a color that means a win or
 * a loss is never the only thing that says so, because the words say it
 * too (not everyone tells gold from red, and a screen reader reads no bar).
 */
import { ComponentType } from 'discord.js'
import { describe, expect, it } from 'vitest'

import type { DiscordPlayer } from '../../../shared/features/discord.ts'
import type { EconomyState, IncomeResult } from '../../../shared/features/economy.ts'
import type { HeistState } from '../../../shared/features/heist.ts'
import type { BlackjackDetail, Card, HandResult } from '../../../shared/games/blackjack.ts'
import type { RouletteTable } from '../../../shared/games/roulette.ts'
import type { RoundView } from '../../../shared/rounds.ts'
import { flipView } from '../../../bot/coinflip.ts'
import { DEFAULT_SETTINGS } from '../../../bot/commands.ts'
import { collectView, incomeView } from '../../../bot/economy.ts'
import { textEmojis } from '../../../bot/emojis.ts'
import { helpView, welcomeView } from '../../../bot/help.ts'
import { stealView, targetsView, vaultView } from '../../../bot/heist.ts'
import { dropView, newsView } from '../../../bot/news.ts'
import { POCKET_ACCENT, spinView } from '../../../bot/roulette.ts'
import { shopDoorView, shopView } from '../../../bot/shop.ts'
import { balanceView, leaderboardView } from '../../../bot/standings.ts'
import { ACCENT, type Payload, TIER_COLORS } from '../../../bot/ui.ts'
import { tableView } from '../../../bot/views.ts'

const OWNER = '412345678901234567'
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const at = (ms: number) => new Date(NOW + ms).toISOString()
const wallet = { seasonId: 1, balance: 1_050, vault: 200, version: 2 }

// ---------------------------------------------------------------- one of every card

function blackjack(player: Card[], dealer: Card[], result: HandResult | null, payout: number) {
  const settled = result !== null
  const round: RoundView<BlackjackDetail> = {
    id: 42,
    game: 'blackjack',
    userId: 'u1',
    status: settled ? 'settled' : 'open',
    stake: 100,
    payout: settled ? payout : null,
    multiplier: null,
    detail: {
      bet: 100,
      hands: [
        {
          cards: player,
          stake: 100,
          doubled: false,
          done: settled,
          result,
          payout: settled ? payout : null,
        },
      ],
      active: settled ? null : 0,
      dealer,
      peeked: false,
      moves: settled ? [{ hand: 0, move: 'stand' }] : [],
      slowReveal: false,
      idle: false,
    },
    summary: null,
    bigBet: false,
    allIn: false,
    steps: 1,
    startedAt: at(-MINUTE),
    settledAt: settled ? at(0) : null,
  }
  return tableView({
    round,
    balance: 1_100,
    name: 'Tyton',
    ownerId: OWNER,
    cards: textEmojis.card,
    minBet: 25,
  })
}

function flip(face: 'heads' | 'tails' | null) {
  return flipView({
    name: 'Tyton',
    ownerId: OWNER,
    call: 'heads',
    bet: '50',
    emojis: textEmojis,
    landed: face
      ? {
          face,
          stake: 50,
          payout: face === 'heads' ? 98 : 0,
          balance: 1_000,
          tally: [{ face, net: face === 'heads' ? 48 : -50 }],
          minBet: 25,
        }
      : null,
  })
}

const income = (extra: Partial<IncomeResult>): IncomeResult => ({
  command: 'work',
  outcome: 'paid',
  amount: 12,
  drawn: 12,
  line: 'You parked cars for the high rollers.',
  readyAt: at(60 * MINUTE),
  posted: false,
  ...extra,
})

const economy: EconomyState = {
  seasonId: 1,
  version: 1,
  income: { tier: 'base', perDay: 20, capHours: 24, since: at(-DAY) },
  streak: { claimedToday: true, days: 3, bonus: 15, nextBonus: 20, maxBonus: 50 },
  cooldowns: { work: null, hustle: null, crime: null },
  ranks: {
    boughtToday: false,
    next: { tier: 'bronze', price: 500, perDay: 40, unlockDay: 2, unlocksAt: at(-MINUTE) },
    ladder: [],
    closesAt: at(9 * DAY),
  },
  challenges: { day: '2026-12-01', resetsAt: at(DAY), list: [] },
  drops: [],
  activity: [],
}

const heist: HeistState = {
  seasonId: 1,
  phase: 'open',
  gameDay: '2026-12-01',
  nextResetAt: at(DAY),
  freezeAt: at(8 * DAY),
  me: {
    attemptsUsed: 0,
    attemptsAllowed: 2,
    extraBought: false,
    charges: 0,
    immuneUntil: null,
    shieldsThisWeek: 0,
    weekEndsAt: at(3 * DAY),
    vaultMoved: false,
    stolenToday: 0,
    lossCap: 120,
  },
  targets: [],
}

const player = (place: number, name: string, netWorth: number): DiscordPlayer => ({
  userId: `u${place}`,
  discordId: null,
  username: name.toLowerCase(),
  displayName: name,
  tier: 'base',
  balance: netWorth,
  vault: 0,
  netWorth,
  place,
})
const players = [player(1, 'Alice', 4_000), player(2, 'Tyton', 3_000), player(3, 'Bob', 2_000)]

const steal = (outcome: 'success' | 'failed' | 'blocked') =>
  stealView(
    {
      steal: {
        id: 1,
        seasonId: 1,
        thiefId: 'u2',
        targetId: 'u1',
        gameDay: '2026-12-01',
        outcome,
        amount: outcome === 'success' ? 42 : 0,
        fine: outcome === 'failed' ? 25 : 0,
        thiefRank: 2,
        targetRank: 1,
        createdAt: at(0),
      },
      wallet,
      immuneUntil: outcome === 'failed' ? null : at(DAY),
      attemptsUsed: 1,
    },
    'Tyton',
    'Alice',
  )

const table = (state: RouletteTable['state'], number: number | null): RouletteTable => ({
  id: 5,
  game: 'roulette',
  roundNo: 12,
  state,
  opensAt: at(-MINUTE),
  closesAt: at(20_000),
  settledAt: number === null ? null : at(0),
  result: number === null ? null : { number },
  rounds: [
    {
      id: 1,
      game: 'roulette',
      userId: 'u1',
      status: number === null ? 'open' : 'settled',
      stake: 50,
      payout: number === null ? null : 100,
      multiplier: null,
      detail: {
        spin: 12,
        bets: [{ spot: 'red', amount: 50 }],
        number,
        wins: number === null ? [] : ['red'],
      },
      summary: null,
      bigBet: false,
      allIn: false,
      steps: 0,
      startedAt: at(-MINUTE),
      settledAt: number === null ? null : at(0),
    },
  ],
  version: 3,
})
const names = new Map([['u1', 'Tyton']])

/** Each card, with the outcome its color stands for: a win, a loss, or neither. */
const GALLERY: [string, Payload, 'win' | 'loss' | null][] = [
  ['a hand in play', blackjack(['9s', '7d'], ['Kh'], null, 0), null],
  ['a hand won', blackjack(['Ts', '9d'], ['Kh', '7c'], 'win', 200), 'win'],
  ['a hand lost', blackjack(['Ts', '6d', '9c'], ['Kh', '7c'], 'bust', 0), 'loss'],
  ['a hand pushed', blackjack(['Ts', '7d'], ['Kh', '7c'], 'push', 100), null],
  ['a coin in the air', flip(null), null],
  ['a flip won', flip('heads'), 'win'],
  ['a flip lost', flip('tails'), 'loss'],
  [
    'roulette, betting',
    spinView({ table: table('betting', null), phase: 'betting', names, emojis: textEmojis }),
    null,
  ],
  [
    'roulette, rolling',
    spinView({ table: table('betting', null), phase: 'rolling', names, emojis: textEmojis }),
    null,
  ],
  [
    'roulette, drawn',
    spinView({ table: table('settled', 32), phase: 'drawn', names, emojis: textEmojis }),
    null,
  ],
  ['work', incomeView(income({}), 1_062, 'Tyton', 'Slut'), 'win'],
  [
    'a big score',
    incomeView(
      income({ command: 'crime', amount: 900, drawn: 900, posted: true }),
      1_950,
      'Tyton',
      'Slut',
    ),
    'win',
  ],
  [
    'a fine',
    incomeView(
      income({ command: 'crime', outcome: 'fined', amount: 30, drawn: 30 }),
      1_020,
      'Tyton',
      'Slut',
    ),
    'loss',
  ],
  [
    'collect',
    collectView(
      { collected: { income: 20, bonus: 15, streak: 3 }, wallet, state: economy },
      'Tyton',
    ),
    'win',
  ],
  ['the vault', vaultView({ direction: 'deposit', amount: 200, wallet }, 'Tyton'), null],
  [
    'who to rob',
    targetsView({
      name: 'Tyton',
      ownerId: OWNER,
      meId: 'u2',
      players,
      state: heist,
      now: NOW,
      settings: DEFAULT_SETTINGS,
    }),
    null,
  ],
  ['a steal', steal('success'), 'win'],
  ['a steal caught', steal('failed'), 'loss'],
  ['a steal stopped', steal('blocked'), null],
  ['the shop door', shopDoorView('Tyton', OWNER), null],
  [
    'the shop',
    shopView({
      name: 'Tyton',
      ownerId: OWNER,
      facts: { balance: 1_050, economy, heist },
      settings: DEFAULT_SETTINGS,
      now: NOW,
    }),
    null,
  ],
  [
    'a balance',
    balanceView({
      userId: 'u2',
      displayName: 'Tyton',
      balance: 1_050,
      vault: 200,
      tier: 'silver',
      place: 2,
      players: 3,
      season: { name: 'December', endsAt: at(9 * DAY), over: false },
    }),
    null,
  ],
  [
    'the leaderboard',
    leaderboardView({
      me: 'u2',
      season: { id: 1, name: 'December', endsAt: at(9 * DAY), over: false },
      players,
    }),
    null,
  ],
  ['an empty leaderboard', leaderboardView({ me: 'u2', season: null, players: [] }), null],
  ['help', helpView(DEFAULT_SETTINGS), null],
  [
    'a welcome',
    welcomeView(
      'Alice',
      {
        user: { id: 'u9', username: 'alice', displayName: 'Alice' },
        created: true,
        wallet: { balance: 1_000, vault: 0 },
      },
      DEFAULT_SETTINGS,
    ),
    null,
  ],
  [
    'a drop',
    dropView({ id: 7, pot: 300, winners: 3, share: 100, names: ['Alice'], taken: 1, closed: null }),
    null,
  ],
  [
    'a drop gone',
    dropView({
      id: 7,
      pot: 300,
      winners: 3,
      share: 100,
      names: ['Alice', 'Bob', 'Tyton'],
      taken: 3,
      closed: 'empty',
    }),
    null,
  ],
  [
    'news',
    newsView(
      [{ id: 1, kind: 'steal', tone: 'win', body: 'Alice robbed Bob of 40.', createdAt: at(0) }],
      NOW,
    ),
    'win',
  ],
]

/** Each block's words, in order. */
function blocks(payload: Payload): { accent: number | undefined; words: string }[] {
  return payload.components.map((block) => ({
    accent: block.accent_color ?? undefined,
    words: block.components
      .flatMap((part) => (part.type === ComponentType.TextDisplay ? [part.content] : []))
      .join('\n'),
  }))
}

describe('one look', () => {
  it('leads every card with its mark, in its heading or at the start of its first line', () => {
    const mark = /^(### )?(\p{Extended_Pictographic}|<a?:\w+:\d+>)/u
    for (const [name, payload] of GALLERY) {
      for (const block of blocks(payload)) expect(block.words, name).toMatch(mark)
    }
  })

  it('colors every card from the site’s palette', () => {
    const palette = new Set<number>([
      ...Object.values(ACCENT),
      ...Object.values(TIER_COLORS),
      ...Object.values(POCKET_ACCENT),
    ])
    for (const [name, payload] of GALLERY) {
      for (const block of blocks(payload)) expect(palette.has(block.accent ?? -1), name).toBe(true)
    }
  })

  it('says in words what a win or a loss color says', () => {
    const won = /\+[\d,]+|\bwins\b|\brobbed\b|\bcollected\b/
    const lost = /−[\d,]+|\bloses\b|\bcaught\b|\bfine\b/
    for (const [name, payload, outcome] of GALLERY) {
      const [block] = blocks(payload)
      if (!block) throw new Error(`${name} is empty`)
      if (outcome === 'win') {
        expect(block.accent, name).toBe(ACCENT.win)
        expect(block.words, name).toMatch(won)
      } else if (outcome === 'loss') {
        expect(block.accent, name).toBe(ACCENT.loss)
        expect(block.words, name).toMatch(lost)
      } else {
        // Red is only ever a loss. Gold on a card that is neither is the site's own: a drop's
        // chips on offer, and the leaderboard's trophy.
        expect(block.accent, name).not.toBe(ACCENT.loss)
        if (!['a drop', 'the leaderboard'].includes(name)) {
          expect(block.accent, name).not.toBe(ACCENT.win)
        }
      }
    }
  })
})
