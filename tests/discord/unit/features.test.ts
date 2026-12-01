/**
 * The cards of every feature past blackjack (bot/economy.ts, coinflip.ts,
 * roulette.ts, heist.ts, shop.ts, standings.ts, news.ts): what each says,
 * the buttons it carries and the ids they read back. Every card goes
 * through discord.js's own checks and Discord's limits for one Components
 * V2 message: 40 components, 4,000 characters of text, 5 buttons a row,
 * labels of 80, ids of 100 and no id twice.
 */
import {
  ButtonStyle,
  ComponentType,
  createComponentBuilder,
  MessageFlags,
  ModalBuilder,
} from 'discord.js'
import { describe, expect, it } from 'vitest'

import type { DiscordNewsItem, DiscordPlayer } from '../../../shared/features/discord.ts'
import type { EconomyState, IncomeResult } from '../../../shared/features/economy.ts'
import type { HeistState, StealResponse } from '../../../shared/features/heist.ts'
import type { StealOutcome } from '../../../shared/steals.ts'
import type { RouletteBet, RouletteTable } from '../../../shared/games/roulette.ts'
import type { RoundView } from '../../../shared/rounds.ts'
import { type FlipInput, flipId, flipView, parseFlipId } from '../../../bot/coinflip.ts'
import { CasinoError } from '../../../bot/casino.ts'
import { DEFAULT_SETTINGS } from '../../../bot/commands.ts'
import { collectView, incomeView } from '../../../bot/economy.ts'
import { coinAsText, motionAsText, pocketAsText } from '../../../bot/emojis.ts'
import { robId, stealView, targetsView, vaultView } from '../../../bot/heist.ts'
import { forDiscord, refusalText } from '../../../bot/kit.ts'
import { asSentence, type DropCard, dropId, dropView, newsView } from '../../../bot/news.ts'
import {
  betModal,
  POCKET_ACCENT,
  quickId,
  readBets,
  spinView,
  type SpinPhase,
} from '../../../bot/roulette.ts'
import { parseShopId, shopDoorView, shopId, shopView, type ShopFacts } from '../../../bot/shop.ts'
import { leaderboardView } from '../../../bot/standings.ts'
import {
  ACCENT,
  button,
  clip,
  LABEL_MOST,
  type Payload,
  relativeTime,
  TIER_COLORS,
} from '../../../bot/ui.ts'

const OWNER = '412345678901234567'
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const at = (ms: number) => new Date(NOW + ms).toISOString()

// ---------------------------------------------------------------- reading a card

interface Part {
  type: ComponentType
  content?: string
  components?: Part[]
  label?: string
  custom_id?: string
  disabled?: boolean
  style?: ButtonStyle
  accent_color?: number
}

function partsOf(payload: Payload): Part[] {
  const out: Part[] = []
  const walk = (part: Part) => {
    out.push(part)
    for (const child of part.components ?? []) walk(child)
  }
  for (const component of payload.components) walk(component as unknown as Part)
  return out
}

const textsOf = (payload: Payload) =>
  partsOf(payload).flatMap((part) =>
    part.type === ComponentType.TextDisplay ? [part.content] : [],
  )
const textOf = (payload: Payload) => textsOf(payload).join('\n')
const buttonsOf = (payload: Payload) =>
  partsOf(payload).filter((part) => part.type === ComponentType.Button)
const accentOf = (payload: Payload) => payload.components.map((c) => c.accent_color)

/** A card as Discord would take it, or the test fails on the rule it breaks. */
function card(payload: Payload): Payload {
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2)
  for (const component of payload.components) {
    expect(() => createComponentBuilder(component).toJSON()).not.toThrow()
  }
  const parts = partsOf(payload)
  expect(parts.length).toBeLessThanOrEqual(40)
  const texts = textsOf(payload)
  for (const content of texts) expect(content?.trim()).toBeTruthy()
  expect(texts.reduce((sum, content) => sum + (content?.length ?? 0), 0)).toBeLessThanOrEqual(4000)
  for (const part of parts) {
    if (part.type === ComponentType.ActionRow) {
      expect(part.components?.length).toBeLessThanOrEqual(5)
    }
  }
  const buttons = buttonsOf(payload)
  for (const b of buttons) {
    expect(b.label?.length).toBeLessThanOrEqual(80)
    expect(b.custom_id?.length).toBeLessThanOrEqual(100)
  }
  const ids = buttons.map((b) => b.custom_id)
  expect(new Set(ids).size).toBe(ids.length)
  return payload
}

// ---------------------------------------------------------------- fixtures

function player(place: number, name: string, netWorth: number, extra: Partial<DiscordPlayer> = {}) {
  return {
    userId: `u${place}`,
    discordId: null,
    username: name.toLowerCase(),
    displayName: name,
    tier: 'base',
    balance: netWorth,
    vault: 0,
    netWorth,
    place,
    ...extra,
  } satisfies DiscordPlayer
}

function economyState(extra: Partial<EconomyState> = {}): EconomyState {
  return {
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
    ...extra,
  }
}

function heistState(
  me: Partial<HeistState['me']> = {},
  extra: Partial<HeistState> = {},
): HeistState {
  return {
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
      ...me,
    },
    targets: [],
    ...extra,
  }
}

// ---------------------------------------------------------------- income

describe('income', () => {
  const work: IncomeResult = {
    command: 'work',
    outcome: 'paid',
    amount: 4,
    drawn: 4,
    line: 'You parked cars for the high rollers.',
    readyAt: at(60 * MINUTE),
    posted: false,
  }

  it('tells the room what the member did, what it paid and when to go again', () => {
    const view = card(incomeView(work, 1004, 'Tyton', 'Slut'))
    expect(textsOf(view)).toEqual([
      '**Tyton** parked cars for the high rollers. **+4**',
      `-# 💼 Work again ${relativeTime(work.readyAt)} · Balance 1,004`,
    ])
    expect(accentOf(view)).toEqual([ACCENT.win])
  })

  it('heads a big score for everyone', () => {
    const big = card(
      incomeView(
        {
          ...work,
          command: 'crime',
          amount: 400,
          drawn: 400,
          line: 'You hit the vault.',
          posted: true,
        },
        1400,
        'Tyton',
        'Slut',
      ),
    )
    expect(textsOf(big)[0]).toBe('### 💰 Big score')
    expect(textOf(big)).toContain('**Tyton** hit the vault. **+400**')
    expect(textOf(big)).toContain('🚨 Crime again')
  })

  it('shows a fine in red, and says when it was more than the wallet held', () => {
    const fine = { ...work, command: 'crime' as const, outcome: 'fined' as const, amount: 30 }
    const short = card(
      incomeView({ ...fine, drawn: 50, line: 'You got caught.' }, 0, 'Tyton', 'Slut'),
    )
    expect(textOf(short)).toContain('**Tyton** got caught. **−30**')
    expect(textOf(short)).toContain('the fine was 50, more than the wallet held · Balance 0')
    expect(accentOf(short)).toEqual([ACCENT.loss])
    const paid = card(
      incomeView({ ...fine, drawn: 30, line: 'You got caught.' }, 70, 'Tyton', 'Slut'),
    )
    expect(textOf(paid)).not.toContain('the fine was')
  })

  it('names the third command as the settings do, and keeps an odd line whole', () => {
    const hustle = { ...work, command: 'hustle' as const, line: 'Shift done.' }
    expect(textOf(card(incomeView(hustle, 1012, 'Tyton', 'Slut')))).toContain('💋 Slut again')
    const renamed = card(incomeView(hustle, 1012, '**Ty**', 'Hustle'))
    expect(textOf(renamed)).toContain('💋 Hustle again')
    expect(textOf(renamed)).toContain('**\\*\\*Ty\\*\\*** · Shift done. **+4**')
  })

  it('adds up the rank income and the streak bonus on .collect', () => {
    const wallet = { seasonId: 1, balance: 1035, vault: 0, version: 2 }
    const both = card(
      collectView(
        { collected: { income: 20, bonus: 15, streak: 3 }, wallet, state: economyState() },
        'Tyton',
      ),
    )
    expect(textsOf(both)).toEqual([
      '**Tyton** collected **+35**: Base rank income 20 and the day 3 streak bonus 15.',
      '-# 🔥 Day 3 streak · tomorrow +20 · Base rank pays 20 a day · Balance 1,035',
    ])
    const incomeOnly = card(
      collectView(
        { collected: { income: 20, bonus: 0, streak: 3 }, wallet, state: economyState() },
        'Tyton',
      ),
    )
    expect(textOf(incomeOnly)).toContain('collected **+20**: Base rank income 20.')
    expect(textOf(incomeOnly)).toContain('🔥 Streak bonus collected today')
  })
})

// ---------------------------------------------------------------- the leaderboard

describe('the leaderboard', () => {
  const season = { id: 1, name: 'December', endsAt: at(9 * DAY), over: false }
  const players = Array.from({ length: 12 }, (_, i) =>
    player(i + 1, `Player${i + 1}`, 5000 - i * 300),
  )

  it('says nobody is on it until someone plays', () => {
    for (const list of [
      { me: 'u1', season: null, players: [] },
      { me: 'u1', season, players: [] },
    ]) {
      expect(textOf(card(leaderboardView(list)))).toBe('Nobody is on the leaderboard yet.')
    }
  })

  it('shows the top ten by net worth, medals first, and marks the member', () => {
    const view = card(leaderboardView({ me: 'u2', season, players }))
    const lines = textOf(view).split('\n')
    expect(lines[0]).toBe('### 🏆 December')
    expect(lines[1]).toBe(`-# The leaderboard · ends ${relativeTime(season.endsAt)}`)
    expect(lines).toContain('🥇 **Player1** · **5,000**')
    expect(lines).toContain('🥈 **Player2** · **4,700** ◂ you')
    expect(lines).toContain('` 4` Player4 · **4,100**')
    expect(lines).toContain('`10` Player10 · **2,300**')
    expect(textOf(view)).not.toContain('Player11')
    expect(lines.at(-1)).toBe('-# Net worth: wallet and vault · 12 players')
  })

  it('tells a member below the ten where they stand, and says when the season ended', () => {
    const view = card(leaderboardView({ me: 'u12', season: { ...season, over: true }, players }))
    expect(textOf(view)).toContain('-# The leaderboard · has ended')
    expect(textOf(view)).toContain('-# You are 12th with 1,700 · Net worth: wallet and vault')
  })
})

// ---------------------------------------------------------------- the coin flip

describe('the coin flip', () => {
  type Landed = NonNullable<FlipInput['landed']>
  const landed = (extra: Partial<Landed> = {}): Landed => ({
    face: 'heads',
    stake: 50,
    payout: 98,
    balance: 1048,
    tally: [{ face: 'heads', net: 48 }],
    minBet: 25,
    ...extra,
  })
  const flip = (result: Landed | null, extra: Partial<FlipInput> = {}) =>
    card(
      flipView({
        name: 'Tyton',
        ownerId: OWNER,
        call: 'heads',
        bet: '50',
        coin: coinAsText,
        moving: motionAsText,
        landed: result,
        ...extra,
      }),
    )

  it('throws the coin before the casino answers, with the bet as typed', () => {
    const view = flip(null, { bet: 'half' })
    expect(textsOf(view)).toEqual([
      '### Coin flip · Tyton',
      '## 🪙',
      'Tyton calls **heads** for **half**… the coin is up.',
    ])
    expect(buttonsOf(view)).toHaveLength(0)
    expect(accentOf(view)).toEqual([ACCENT.play])
  })

  it('lands on a win, with a button for each side at the same bet', () => {
    const view = flip(landed())
    expect(textOf(view)).toContain('## 👑 Heads')
    expect(textOf(view)).toContain('Tyton called **heads** and wins **48**.\n-# Balance 1,048')
    expect(buttonsOf(view).map((b) => [b.label, b.custom_id, b.style, b.disabled])).toEqual([
      ['Heads · 50', flipId('heads', 50, OWNER), ButtonStyle.Primary, undefined],
      ['Tails · 50', flipId('tails', 50, OWNER), ButtonStyle.Secondary, undefined],
    ])
    expect(accentOf(view)).toEqual([ACCENT.win])
  })

  it('lands on a loss, and turns the buttons off when the wallet cannot cover the bet', () => {
    const view = flip(landed({ face: 'tails', payout: 0, balance: 20 }))
    expect(textOf(view)).toContain('## ⭐ Tails')
    expect(textOf(view)).toContain('Tyton called **heads** and loses **50**.')
    expect(textOf(view)).toContain('Balance 20 · too little to flip 50 again')
    expect(buttonsOf(view).every((b) => b.disabled)).toBe(true)
    expect(accentOf(view)).toEqual([ACCENT.loss])
  })

  it('keeps a tally of the message’s last ten flips and the net of them all', () => {
    const tally = Array.from({ length: 12 }, (_, i) =>
      i % 2 === 0 ? { face: 'heads' as const, net: 48 } : { face: 'tails' as const, net: -50 },
    )
    const view = flip(landed({ face: 'tails', payout: 0, tally }))
    expect(textOf(view)).toContain(`· ${'👑⭐'.repeat(5)} −12 over 12 flips`)
    expect(textOf(flip(landed()))).not.toContain('over')
  })

  it('reads its buttons back, and nothing else', () => {
    expect(parseFlipId(flipId('tails', 250, OWNER).split(':'))).toEqual({
      side: 'tails',
      bet: 250,
      ownerId: OWNER,
    })
    for (const id of [
      `cf:edge:50:${OWNER}`,
      `cf:heads:-5:${OWNER}`,
      `cf:heads:1e3:${OWNER}`,
      'cf:heads:50:alice',
      'cf:heads:50',
      `rl:heads:50:${OWNER}`,
      `cf:heads:50:${OWNER}:x`,
    ]) {
      expect(parseFlipId(id.split(':'))).toBeNull()
    }
  })
})

// ---------------------------------------------------------------- roulette

describe('roulette', () => {
  function round(
    id: number,
    userId: string,
    bets: RouletteBet[],
    drawn: { number: number; payout: number; wins: string[] } | null = null,
  ): RoundView<RouletteDetail> {
    return {
      id,
      game: 'roulette',
      userId,
      status: drawn ? 'settled' : 'open',
      stake: bets.reduce((sum, bet) => sum + bet.amount, 0),
      payout: drawn?.payout ?? null,
      multiplier: null,
      detail: { spin: 12, bets, number: drawn?.number ?? null, wins: drawn?.wins ?? [] },
      summary: null,
      bigBet: false,
      allIn: false,
      steps: 0,
      startedAt: at(-MINUTE),
      settledAt: drawn ? at(0) : null,
    }
  }
  type RouletteDetail = RouletteTable['rounds'][number]['detail']

  const open: RouletteTable = {
    id: 5,
    game: 'roulette',
    roundNo: 12,
    state: 'betting',
    opensAt: at(-MINUTE),
    closesAt: at(20_000),
    settledAt: null,
    result: null,
    rounds: [
      round(1, 'u1', [
        { spot: 'red', amount: 50 },
        { spot: '17', amount: 25 },
      ]),
      round(2, 'u2', [{ spot: 'odd', amount: 100 }]),
    ],
    version: 3,
  }
  const names = new Map([
    ['u1', 'Tyton'],
    ['u2', 'Alice'],
  ])
  const spin = (table: RouletteTable, phase: SpinPhase) =>
    card(spinView({ table, phase, names, pocket: pocketAsText, moving: motionAsText }))

  it('reads bets as the site’s message box does', () => {
    expect(readBets('50 red', '.rl')).toEqual({ ok: true, bets: [{ amount: '50', spot: 'red' }] })
    expect(readBets('red 50', '.rl')).toEqual({ ok: true, bets: [{ amount: '50', spot: 'red' }] })
    expect(readBets('50 red, 17, 10 1st12', '.rl')).toEqual({
      ok: true,
      bets: [
        { amount: '50', spot: 'red' },
        { amount: '50', spot: '17' },
        { amount: '10', spot: '1st12' },
      ],
    })
    expect(readBets('half black', '!roulette')).toEqual({
      ok: true,
      bets: [{ amount: 'half', spot: 'black' }],
    })
  })

  it('says what is missing from a bet, with the command as the member typed it', () => {
    expect(readBets('  ', '.rl')).toEqual({
      ok: false,
      error: 'Type a bet and a place after .rl, like .rl 50 red.',
    })
    expect(readBets('50', '!roulette')).toEqual({
      ok: false,
      error: 'Say where it goes, like !roulette 50 red.',
    })
    expect(readBets('red', '.rl')).toEqual({
      ok: false,
      error: 'Say how much goes on Red, like .rl 50 red.',
    })
    const purple = readBets('50 purple', '.rl')
    expect(purple.ok).toBe(false)
    expect(!purple.ok && purple.error).toMatch(/^"purple" is not a place on the table/)
  })

  it('shows the open round: every bet, when betting closes, and a button for each quick bet', () => {
    const view = spin(open, 'betting')
    expect(textsOf(view)).toEqual([
      `### 🎡 Roulette · Round 12\n-# Bets close ${relativeTime(open.closesAt)}. Each new bet moves it back a little.`,
      '**Tyton** 50 on Red · 25 on 17\n**Alice** 100 on Odd',
      '-# 175 on the table · 2 players',
    ])
    expect(buttonsOf(view).map((b) => [b.label, b.custom_id])).toEqual([
      ['Red', quickId(5, 'red')],
      ['Black', quickId(5, 'black')],
      ['Odd', quickId(5, 'odd')],
      ['Even', quickId(5, 'even')],
      ['Other bet', quickId(5, 'any')],
    ])
    expect(accentOf(view)).toEqual([ACCENT.play])
  })

  it('takes the buttons off while the ball rolls', () => {
    const view = spin(open, 'rolling')
    expect(textsOf(view)[0]).toBe(
      '### 🎡 Roulette · Round 12\n-# No more bets. The ball is rolling…',
    )
    expect(buttonsOf(view)).toHaveLength(0)
  })

  it('shows the number in its color and everyone’s result, winners first', () => {
    const drawn: RouletteTable = {
      ...open,
      state: 'settled',
      settledAt: at(0),
      result: { number: 17 },
      rounds: [
        round(1, 'u1', [{ spot: 'red', amount: 75 }], { number: 17, payout: 0, wins: [] }),
        round(2, 'u2', [{ spot: 'odd', amount: 100 }], { number: 17, payout: 200, wins: ['odd'] }),
        round(3, 'u3', [{ spot: 'black', amount: 30 }], {
          number: 17,
          payout: 60,
          wins: ['black'],
        }),
      ],
    }
    const view = spin(drawn, 'drawn')
    expect(textsOf(view)).toEqual([
      '### 🎡 Roulette · Round 12',
      '## ⚫ 17 Black',
      '**Alice** +100 · won on Odd\n**A player** +30 · won on Black\n**Tyton** −75',
      '-# 205 bet · 260 paid back',
    ])
    expect(accentOf(view)).toEqual([POCKET_ACCENT.black])
    expect(buttonsOf(view)).toHaveLength(0)
    const zero = spin({ ...drawn, result: { number: 0 }, rounds: [] }, 'drawn')
    expect(textOf(zero)).toContain('## 🟢 0 Green')
    expect(textOf(zero)).toContain('Nobody bet on this round.')
    expect(accentOf(zero)).toEqual([POCKET_ACCENT.green])
  })

  it('stays inside one message when the wheel is crowded', () => {
    const many = Array.from({ length: 37 }, (_, n) => ({ spot: String(n), amount: 5 }))
    const crowd = Array.from({ length: 30 }, (_, i) => round(i + 1, `u${i + 1}`, many))
    const view = spin({ ...open, rounds: crowd }, 'betting')
    expect(textOf(view)).toContain('**Tyton** 5 on 0 · 5 on 1 · 5 on 2 · 5 on 3 · and 33 more')
    expect(textOf(view)).toContain('-# and 10 more players')
    expect(textOf(view)).toContain('-# 5,550 on the table · 30 players')
  })

  it('asks how much for a quick bet, and for the whole bet for Other bet', () => {
    const red = betModal(5, 12, 'red', '10')
    expect(red.custom_id).toBe('rlm:5:red')
    expect(red.title).toBe('Bet on Red')
    expect(red.components[0]?.component).toMatchObject({ custom_id: 'bet', value: '10' })
    const any = betModal(5, 12, 'any', '50')
    expect(any.title).toBe('Bet on round 12')
    expect(any.components[0]?.component).toMatchObject({ placeholder: '50 17' })
    expect(betModal(5, null, 'any', '50').title).toBe('Bet on roulette')
    for (const modal of [red, any]) {
      expect(() => new ModalBuilder(modal as never).toJSON()).not.toThrow()
    }
  })
})

// ---------------------------------------------------------------- steals and the vault

describe('steals and the vault', () => {
  // Tyton is 2nd. Alice is above; everyone else below, where a steal takes 0.5%.
  const players = [
    player(1, 'Alice', 4000),
    player(2, 'Tyton', 3000),
    player(3, 'Bob', 2000),
    player(4, 'Carol', 100),
    player(5, 'Dave', 1000),
    player(6, 'Erin', 2000, { balance: 0, vault: 2000 }),
    player(7, 'Frank', 3000),
    player(8, 'Gus', 1000),
  ]
  const targets = [
    { userId: 'u3', immuneUntil: at(30 * MINUTE), triedToday: false, capLeft: 80 },
    { userId: 'u5', immuneUntil: null, triedToday: true, capLeft: 40 },
    { userId: 'u7', immuneUntil: null, triedToday: false, capLeft: 0 },
  ]
  const list = (state: HeistState, extra: { players?: DiscordPlayer[]; name?: string } = {}) =>
    card(
      targetsView({
        name: extra.name ?? 'Tyton',
        ownerId: OWNER,
        meId: 'u2',
        players: extra.players ?? players,
        state,
        now: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    )

  it('lists everyone with what a steal would take, or why they cannot be robbed', () => {
    const view = list(heistState({}, { targets }))
    expect(textsOf(view)).toEqual([
      '### 🦹 Who to rob · Tyton\n-# 2 attempts left today · a steal works 55% of the time, unless a shield stops it',
      [
        '**Alice** · wallet 4,000 · a steal takes **72**',
        `-# Bob · wallet 2,000 · immune, robbable again ${relativeTime(at(30 * MINUTE))}`,
        '-# Carol · wallet 100 · under 250 net worth',
        '-# Dave · wallet 1,000 · tried today',
        '-# Erin · wallet 0 · empty wallet',
        '-# Frank · wallet 3,000 · lost all they can today',
        '-# Gus · wallet 1,000 · too little in the wallet for a steal of 10',
      ].join('\n'),
    ])
    expect(buttonsOf(view).map((b) => [b.label, b.custom_id, b.style])).toEqual([
      ['Rob Alice', robId('u1', OWNER), ButtonStyle.Danger],
    ])
    expect(accentOf(view)).toEqual([ACCENT.play])
  })

  it('takes the buttons away with the attempts, and points to the shop once', () => {
    const spent = list(heistState({ attemptsUsed: 2 }))
    expect(textOf(spent)).toContain('-# No attempts left today: .shop sells one more ·')
    expect(buttonsOf(spent)).toHaveLength(0)
    expect(accentOf(spent)).toEqual([ACCENT.even])
    const bought = list(heistState({ attemptsUsed: 3, attemptsAllowed: 3, extraBought: true }))
    expect(textOf(bought)).toContain('-# No attempts left today ·')
    expect(textOf(bought)).not.toContain('.shop')
    expect(textOf(list(heistState({ attemptsUsed: 1 })))).toContain('-# 1 attempt left today ·')
  })

  it('says when steals are closed, and when nobody else plays', () => {
    expect(textOf(list(heistState({}, { phase: 'final_day' })))).toContain(
      'Steals are off for the season’s final day.',
    )
    expect(textOf(list(heistState({}, { phase: 'upcoming' })))).toContain(
      'Steals open when the season is running.',
    )
    const alone = list(heistState(), { players: [player(2, 'Tyton', 3000)] })
    expect(textOf(alone)).toContain('Nobody else is playing yet.')
    expect(buttonsOf(alone)).toHaveLength(0)
  })

  it('fits a crowded season in one message, with at most 25 rob buttons', () => {
    // Display names are up to 20 characters (shared/accounts.ts).
    const crowd = Array.from({ length: 45 }, (_, i) =>
      player(i + 1, `${'Highroller'.padEnd(17, 'x')}${String(i + 1).padStart(3, '0')}`, 90_000 - i),
    )
    const view = list(heistState(), { players: crowd })
    expect(buttonsOf(view)).toHaveLength(25)
    expect(textOf(view)).toContain('-# and 14 more players')
  })

  it('tells everyone how a steal went', () => {
    const steal = {
      id: 1,
      seasonId: 1,
      thiefId: 'u2',
      targetId: 'u1',
      gameDay: '2026-12-01',
      outcome: 'success' as StealOutcome,
      amount: 42,
      fine: 0,
      thiefRank: 2,
      targetRank: 1,
      createdAt: at(0),
    }
    const answer = (extra: Partial<StealResponse>, outcome: Partial<typeof steal> = {}) =>
      card(
        stealView(
          {
            steal: { ...steal, ...outcome },
            wallet: { seasonId: 1, balance: 1042, vault: 0, version: 2 },
            immuneUntil: at(DAY),
            attemptsUsed: 1,
            ...extra,
          },
          'Tyton',
          'Alice',
        ),
      )
    const won = answer({})
    expect(textsOf(won)).toEqual([
      '🦹 **Tyton** robbed **Alice** of **42**!',
      `-# Alice can be robbed again ${relativeTime(at(DAY))} · Tyton has 1,042`,
    ])
    expect(accentOf(won)).toEqual([ACCENT.win])
    const caught = answer(
      { immuneUntil: null, wallet: { seasonId: 1, balance: 975, vault: 0, version: 2 } },
      { outcome: 'failed', amount: 0, fine: 25 },
    )
    expect(textsOf(caught)).toEqual([
      '🚓 **Tyton** tried to rob **Alice** and got caught: a **25** fine, paid to Alice.',
      '-# Tyton has 975',
    ])
    expect(accentOf(caught)).toEqual([ACCENT.loss])
    const blocked = answer({}, { outcome: 'blocked', amount: 0 })
    expect(textsOf(blocked)[0]).toBe('🛡️ **Alice**’s shield stopped **Tyton**. Nothing was taken.')
    expect(accentOf(blocked)).toEqual([ACCENT.info])
    const spent = answer({ immuneUntil: null }, { outcome: 'blocked', amount: 0 })
    expect(textsOf(spent)[1]).toBe('-# The shield charge is spent')
  })

  it('shows a vault move both ways', () => {
    const wallet = { seasonId: 1, balance: 500, vault: 500, version: 3 }
    const locked = card(vaultView({ direction: 'deposit', amount: 500, wallet }, 'Tyton'))
    expect(textsOf(locked)).toEqual([
      '🔒 **Tyton** locked **500** in the vault, safe from steals.',
      '-# Wallet 500 · Vault 500 · One vault move a day',
    ])
    const taken = card(vaultView({ direction: 'withdraw', amount: 250, wallet }, 'Tyton'))
    expect(textsOf(taken)[0]).toBe('🔓 **Tyton** took **250** out of the vault, ready to bet.')
  })
})

// ---------------------------------------------------------------- the shop

describe('the shop', () => {
  const facts = (extra: Partial<ShopFacts> = {}): ShopFacts => ({
    balance: 3000,
    economy: economyState(),
    heist: heistState({ charges: 1, shieldsThisWeek: 1 }),
    ...extra,
  })
  const shop = (f: ShopFacts, note?: string) =>
    card(
      shopView({
        name: 'Tyton',
        ownerId: OWNER,
        facts: f,
        settings: DEFAULT_SETTINGS,
        now: NOW,
        ...(note ? { note } : {}),
      }),
    )
  const states = (view: Payload) =>
    buttonsOf(view).map((b) => [b.label, b.disabled === true] as const)

  it('sells a shield charge, an extra attempt and the next rank, priced from the wallet', () => {
    const view = shop(facts())
    expect(textsOf(view)).toEqual([
      '### 🛒 Shop · Tyton\n-# Only you see this · Wallet 3,000 · Base rank',
      '🛡️ **Shield charge** · 60\n-# Blocks the next steal on you. You hold 1 of 2 · 1 of 3 bought this week',
      '🎯 **Extra steal attempt** · 60\n-# One more steal today: 0 of 2 used',
      '⭐ **Bronze rank** · 500\n-# Income 40 a day, up from 20',
    ])
    expect(buttonsOf(view).map((b) => [b.label, b.custom_id, b.disabled])).toEqual([
      ['Shield · 60', shopId('shield', OWNER), undefined],
      ['Attempt · 60', shopId('extra', OWNER), undefined],
      ['Bronze · 500', shopId('rank', OWNER, 'bronze'), undefined],
    ])
    expect(accentOf(view)).toEqual([ACCENT.play])
  })

  it('turns off what cannot be bought, and says why', () => {
    const full = shop(facts({ heist: heistState({ charges: 2, extraBought: true }) }))
    expect(textOf(full)).toContain('You hold 2 of 2 · The most you can hold')
    expect(textOf(full)).toContain('0 of 2 used · Bought today')
    expect(states(full)).toEqual([
      ['Shield · 60', true],
      ['Attempt · 60', true],
      ['Bronze · 500', false],
    ])
    const week = shop(facts({ heist: heistState({ shieldsThisWeek: 3 }) }))
    expect(textOf(week)).toContain(`3 of 3 bought this week, more ${relativeTime(at(3 * DAY))}`)
    const poor = shop(facts({ balance: 20 }))
    expect(textOf(poor).match(/Not enough in your wallet/g)).toHaveLength(3)
    expect(states(poor).every(([, off]) => off)).toBe(true)
    const frozen = shop(facts({ heist: heistState({}, { phase: 'final_day' }) }))
    expect(textOf(frozen).match(/Not while steals are closed/g)).toHaveLength(2)
  })

  it('says when the next rank can be bought', () => {
    const ranks = economyState().ranks
    const later = economyState({
      ranks: { ...ranks, next: { ...ranks.next!, unlocksAt: at(DAY) } },
    })
    expect(textOf(shop(facts({ economy: later })))).toContain(`Unlocks ${relativeTime(at(DAY))}`)
    const today = economyState({ ranks: { ...ranks, boughtToday: true } })
    expect(textOf(shop(facts({ economy: today })))).toContain('One rank a day: bought today')
    const closed = economyState({ ranks: { ...ranks, closesAt: at(-MINUTE) } })
    expect(textOf(shop(facts({ economy: closed })))).toContain(
      'Rank purchases are closed for the season',
    )
  })

  it('wears the member’s rank, and says when there is nothing higher', () => {
    const top = economyState({
      income: { ...economyState().income, tier: 'crown', perDay: 400 },
      ranks: { ...economyState().ranks, next: null },
    })
    const view = shop(facts({ economy: top }), '🛡️ Bought a shield charge for **60**.')
    expect(textsOf(view)[0]).toBe(
      '### 🛒 Shop · Tyton\n-# Only you see this · Wallet 3,000 · Crown rank\n🛡️ Bought a shield charge for **60**.',
    )
    expect(textOf(view)).toContain('👑 **Crown rank**\n-# The top rank: there is nothing higher.')
    expect(buttonsOf(view)).toHaveLength(2)
    expect(accentOf(view)).toEqual([TIER_COLORS.crown])
    expect(buttonsOf(shop(facts({ economy: null })))).toHaveLength(2)
  })

  it('posts a door that only its member can open', () => {
    const door = card(shopDoorView('Tyton', OWNER))
    expect(textOf(door)).toContain('🛒 **Tyton**, your shop is open')
    expect(buttonsOf(door).map((b) => [b.label, b.custom_id])).toEqual([
      ['Open my shop', shopId('open', OWNER)],
    ])
  })

  it('reads its buttons back, and nothing else', () => {
    expect(parseShopId(shopId('shield', OWNER).split(':'))).toEqual({
      item: 'shield',
      tier: null,
      ownerId: OWNER,
    })
    expect(parseShopId(shopId('rank', OWNER, 'gold').split(':'))).toEqual({
      item: 'rank',
      tier: 'gold',
      ownerId: OWNER,
    })
    for (const id of [
      `shop:rank:mythic:${OWNER}`,
      `shop:rank:${OWNER}`,
      `shop:shield:gold:${OWNER}`,
      `shop:steal:${OWNER}`,
      'shop:open:alice',
      `rob:open:${OWNER}`,
    ]) {
      expect(parseShopId(id.split(':'))).toBeNull()
    }
  })
})

// ---------------------------------------------------------------- the news

describe('the news', () => {
  const item = (extra: Partial<DiscordNewsItem>): DiscordNewsItem => ({
    id: 1,
    kind: 'news',
    tone: 'info',
    body: 'Gold rank unlocks today.',
    createdAt: at(0),
    ...extra,
  })

  it('posts each item in its own color, with a mark, and says what came from the site', () => {
    const view = card(
      newsView(
        [
          item({ id: 1, body: '⭐ Gold rank unlocks today.' }),
          item({ id: 2, kind: 'steal', tone: 'win', body: 'Alice robbed Bob of 40.' }),
          item({ id: 3, kind: 'round', tone: 'loss', body: 'Carol lost 900 on Blackjack' }),
          item({ id: 4, body: 'The season ends tomorrow.', createdAt: at(-5 * MINUTE) }),
        ],
        NOW,
      ),
    )
    expect(accentOf(view)).toEqual([ACCENT.info, ACCENT.win, ACCENT.loss, ACCENT.info])
    expect(textsOf(view)).toEqual([
      '⭐ Gold rank unlocks today.',
      '🦹 Alice robbed Bob of 40.\n-# On the site',
      '💸 Carol lost 900 on Blackjack.\n-# On the site',
      `📣 The season ends tomorrow.\n-# ${relativeTime(at(-5 * MINUTE))}`,
    ])
  })

  it('keeps a name in the news a name', () => {
    const view = card(newsView([item({ body: '**Ty** <@1> hit the jackpot' })], NOW))
    expect(textOf(view)).toBe('📣 \\*\\*Ty\\*\\* \\<\\@1\\> hit the jackpot.')
  })

  it('ends a bare result from the site as a sentence, and leaves a finished one alone', () => {
    expect(asSentence('Carol won 900 on Blackjack, 3x the bet')).toBe(
      'Carol won 900 on Blackjack, 3x the bet.',
    )
    expect(asSentence('Alice robbed Bob of 40.')).toBe('Alice robbed Bob of 40.')
    expect(asSentence('The season ends tomorrow!')).toBe('The season ends tomorrow!')
    expect(asSentence('Last day of the season 🏁')).toBe('Last day of the season 🏁')
    expect(asSentence('Ty went all in on Roulette and lost 500 ')).toBe(
      'Ty went all in on Roulette and lost 500.',
    )
  })

  const drop = (extra: Partial<DropCard> = {}): DropCard => ({
    id: 7,
    pot: 100,
    winners: 3,
    share: 33,
    names: [],
    taken: 0,
    closed: null,
    ...extra,
  })

  it('offers a drop with a Grab button while shares last', () => {
    const view = card(dropView(drop()))
    expect(textsOf(view)).toEqual([
      '### 💰 Chat drop!\n**100** for the first 3 to grab it: **33** each.',
      '-# 3 shares left · on the site too, and it closes when the next drop lands',
    ])
    expect(buttonsOf(view).map((b) => [b.label, b.custom_id, b.style])).toEqual([
      ['Grab 33', dropId(7), ButtonStyle.Success],
    ])
    expect(accentOf(view)).toEqual([ACCENT.win])
    const one = card(dropView(drop({ winners: 1, share: 100 })))
    expect(textsOf(one)[0]).toBe('### 💰 Chat drop!\n**100** for the first to grab it.')
    expect(textOf(one)).toContain('-# 1 share left')
  })

  it('names who grabbed, counts grabs on the site, and closes when the shares are gone', () => {
    const grabbed = card(dropView(drop({ names: ['Alice'], taken: 1 })))
    expect(textOf(grabbed)).toContain('💰 **Alice** grabbed a share.')
    expect(textOf(grabbed)).toContain('-# 2 shares left')
    const gone = card(dropView(drop({ names: ['Alice', 'Bob'], taken: 3 })))
    expect(textOf(gone)).toContain('💰 **Alice**, **Bob** and one more grabbed shares.')
    expect(textOf(gone)).toContain('-# Every share is gone')
    expect(buttonsOf(gone)).toHaveLength(0)
    expect(accentOf(gone)).toEqual([ACCENT.even])
    const site = card(dropView(drop({ winners: 5, taken: 4, names: ['Alice'] })))
    expect(textOf(site)).toContain('💰 **Alice** and 3 more grabbed shares.')
  })

  it('says why a drop closed early', () => {
    expect(textOf(card(dropView(drop({ closed: 'newer' }))))).toContain(
      '-# Closed: a newer drop landed',
    )
    expect(textOf(card(dropView(drop({ closed: 'over', taken: 1, names: ['A'] }))))).toContain(
      '-# Closed: the season is over',
    )
  })
})

// ---------------------------------------------------------------- the casino's words

describe('the casino’s words in Discord', () => {
  it('points to the shop command where the site says its Shop', () => {
    expect(
      forDiscord(
        '🔓 Bronze rank is open: 1,500 chips for 150 a day in income. Buy it in the Shop.',
      ),
    ).toBe('🔓 Bronze rank is open: 1,500 chips for 150 a day in income. Buy it with .shop.')
    const renamed = {
      ...DEFAULT_SETTINGS,
      prefix: '!',
      words: { ...DEFAULT_SETTINGS.words, shop: ['store'] },
    }
    expect(
      forDiscord(
        'You have no steal attempts left today. Buy one more in the Shop, or wait for 4:00 AM.',
        renamed,
      ),
    ).toBe('You have no steal attempts left today. Buy one more with !store, or wait for 4:00 AM.')
  })

  it('drops the site’s advice to reload a page', () => {
    expect(forDiscord('That drop is not there. Reload the chat and try again.')).toBe(
      'That drop is not there.',
    )
    expect(
      forDiscord(
        'You are not in this season yet. Reload the page, and if it keeps happening, ask the admin.',
      ),
    ).toBe('You are not in this season yet. If it keeps happening, ask the admin.')
  })

  it('waits one second, not 1 seconds', () => {
    expect(forDiscord('Slow down a little. Try again in 1 seconds.')).toBe(
      'Slow down a little. Try again in 1 second.',
    )
    expect(forDiscord('Slow down a little. Try again in 11 seconds.')).toBe(
      'Slow down a little. Try again in 11 seconds.',
    )
  })

  it('uses them for refusals and for the news', () => {
    const refusal = new CasinoError(
      409,
      'no_drop',
      'That drop is not there. Reload the chat and try again.',
    )
    expect(refusalText(refusal)).toBe('That drop is not there.')
    const unlock = newsView(
      [
        {
          id: 1,
          kind: 'news',
          tone: 'info',
          body: '🔓 Gold rank is open: 5,000 chips for 400 a day in income. Buy it in the Shop.',
          createdAt: at(0),
        },
      ],
      NOW,
    )
    expect(textOf(card(unlock))).toBe(
      '🔓 Gold rank is open: 5,000 chips for 400 a day in income. Buy it with .shop.',
    )
  })
})

// ---------------------------------------------------------------- buttons

describe('buttons', () => {
  it('cut a label too long for Discord without splitting an emoji', () => {
    expect(clip('Rob Alice', 80)).toBe('Rob Alice')
    const long = `${'a'.repeat(78)}🦹🦹`
    expect(clip(long, 80)).toBe(`${'a'.repeat(78)}…`)
    expect(button({ id: 'x', label: 'y'.repeat(200) }).label).toHaveLength(LABEL_MOST)
  })
})
