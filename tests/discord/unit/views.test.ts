/**
 * What the bot posts for blackjack (bot/views.ts): the table in each of its
 * pictures, the buttons and what they carry, and the building blocks every
 * card shares (bot/ui.ts): names that stay names, places and times. Work,
 * balance and help are here too; the other features' cards are in
 * features.test.ts. Discord's limits for one Components V2 message are 40
 * components and 4,000 characters of text.
 */
import { ButtonStyle, ComponentType, createComponentBuilder, MessageFlags } from 'discord.js'
import { describe, expect, it } from 'vitest'

import type { DiscordBalance } from '../../../shared/features/discord.ts'
import type { IncomeResult } from '../../../shared/features/economy.ts'
import type {
  BlackjackDetail,
  BlackjackHand,
  Card,
  HandResult,
  Move,
} from '../../../shared/games/blackjack.ts'
import type { RoundView } from '../../../shared/rounds.ts'
import { DEFAULT_SETTINGS } from '../../../bot/commands.ts'
import { incomeView } from '../../../bot/economy.ts'
import { helpView } from '../../../bot/help.ts'
import { balanceView } from '../../../bot/standings.ts'
import {
  ACCENT,
  ordinal,
  type Payload,
  plainName,
  relativeTime,
  TIER_COLORS,
  withoutButtons,
} from '../../../bot/ui.ts'
import {
  buttonId,
  type CardText,
  framesFor,
  PAUSE,
  parseButtonId,
  tableView,
} from '../../../bot/views.ts'

const workView = (result: IncomeResult, balance: number, name: string) =>
  incomeView(result, balance, name, 'Slut')

const OWNER = '412345678901234567'
const draw: CardText = (card) => (card === 'back' ? '[back]' : `[${card}]`)

function hand(cards: Card[], extra: Partial<BlackjackHand> = {}): BlackjackHand {
  return { cards, stake: 100, doubled: false, done: false, result: null, payout: null, ...extra }
}

function round(
  detail: Partial<BlackjackDetail>,
  extra: Partial<RoundView<BlackjackDetail>> = {},
): RoundView<BlackjackDetail> {
  return {
    id: 42,
    game: 'blackjack',
    userId: 'u1',
    status: 'open',
    stake: 100,
    payout: null,
    multiplier: null,
    detail: {
      bet: 100,
      hands: [],
      active: 0,
      dealer: [],
      peeked: false,
      moves: [],
      slowReveal: false,
      idle: false,
      ...detail,
    },
    summary: null,
    bigBet: false,
    allIn: false,
    steps: 1,
    startedAt: '2026-12-01T03:00:00.000Z',
    settledAt: null,
    ...extra,
  }
}

/** A settled single hand: the player's cards, the dealer's, and how it ended. */
function settled(
  player: Card[],
  dealer: Card[],
  result: HandResult,
  payout: number,
  extra: Partial<BlackjackDetail> = {},
) {
  return round(
    {
      hands: [hand(player, { done: true, result, payout })],
      active: null,
      dealer,
      moves: [{ hand: 0, move: 'stand' }],
      ...extra,
    },
    { status: 'settled', payout, steps: 2, settledAt: '2026-12-01T03:00:05.000Z' },
  )
}

const parts = (payload: Payload): any[] => payload.components[0]?.components ?? []
const texts = (payload: Payload): string[] =>
  parts(payload)
    .filter((c) => c.type === ComponentType.TextDisplay)
    .map((c) => c.content as string)
const buttons = (payload: Payload): any[] =>
  parts(payload)
    .filter((c) => c.type === ComponentType.ActionRow)
    .flatMap((r) => r.components)

/** Every component, nested ones included, as Discord counts them. */
function componentCount(payload: Payload): number {
  const count = (c: any): number =>
    1 + (c.components ?? []).reduce((n: number, x: any) => n + count(x), 0)
  return payload.components.reduce((n, c) => n + count(c), 0)
}
const textLength = (payload: Payload) => texts(payload).join('').length

const table = (
  r: RoundView<BlackjackDetail>,
  extra: Partial<Parameters<typeof tableView>[0]> = {},
) =>
  tableView({
    round: r,
    balance: 900,
    name: 'Tyton',
    ownerId: OWNER,
    cards: draw,
    minBet: 10,
    ...extra,
  })

describe('names', () => {
  it('shows a name as typed, with nothing in it read as Markdown, a mention or a link', () => {
    expect(plainName('Tyton 🎲')).toBe('Tyton 🎲')
    expect(plainName('**x**')).toBe('\\*\\*x\\*\\*')
    expect(plainName('@everyone')).toBe('\\@everyone')
    expect(plainName('<@123>')).toBe('\\<\\@123\\>')
    expect(plainName('# big')).toBe('\\# big')
    expect(plainName('-# small')).toBe('\\-# small')
    expect(plainName('- item')).toBe('\\- item')
    expect(plainName('[a](https://x.y)')).toBe('\\[a](https://x.y)')
    expect(plainName('||x||')).toBe('\\|\\|x\\|\\|')
  })

  it('counts places and times the way Discord shows them', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ])
    // Rounded up, so a cooldown never reads as over before it is.
    expect(relativeTime('2026-12-01T03:00:00.500Z')).toBe('<t:1796094001:R>')
  })
})

describe('buttons', () => {
  it('packs what a button does into its id and reads it back', () => {
    const move = { kind: 'move', move: 'double', roundId: 123, steps: 4, ownerId: OWNER } as const
    const again = { kind: 'again', bet: 2500, ownerId: OWNER } as const
    expect(parseButtonId(buttonId(move))).toEqual(move)
    expect(parseButtonId(buttonId(again))).toEqual(again)
  })

  it('keeps the longest id inside Discord’s 100 characters', () => {
    const id = buttonId({
      kind: 'move',
      move: 'double',
      roundId: 999_999_999_999_999,
      steps: 999_999_999_999_999,
      ownerId: '99999999999999999999',
    })
    expect(id.length).toBeLessThanOrEqual(100)
    expect(parseButtonId(id)).not.toBeNull()
  })

  it('ignores ids that are not the bot’s or do not read', () => {
    for (const id of [
      'other:hit:1:1:412345678901234567',
      'bj:fold:1:1:412345678901234567',
      'bj:hit:x:1:412345678901234567',
      'bj:hit:1:1:tyton',
      'bj:hit:1:412345678901234567',
      'bj:again:-5:412345678901234567',
      'bj:again:1e3:412345678901234567',
      '',
    ]) {
      expect(parseButtonId(id), id).toBeNull()
    }
  })
})

describe('the pictures of a hand', () => {
  it('shows an open hand in one picture', () => {
    const r = round({ hands: [hand(['9s', '5d'])], dealer: ['7h'] })
    expect(framesFor(r, 'deal')).toEqual([
      { dealerShown: 1, playerCardDown: false, final: true, pauseMs: 0 },
    ])
  })

  it('turns the hole card, then each card the dealer draws, then the result', () => {
    const r = settled(['Ts', '7d'], ['7h', '5c', '2s', '4d'], 'lose', 0)
    expect(framesFor(r, 'stand')).toEqual([
      { dealerShown: 1, playerCardDown: false, final: false, pauseMs: PAUSE.hole },
      { dealerShown: 2, playerCardDown: false, final: false, pauseMs: PAUSE.draw },
      { dealerShown: 3, playerCardDown: false, final: false, pauseMs: PAUSE.draw },
      { dealerShown: 4, playerCardDown: false, final: true, pauseMs: 0 },
    ])
  })

  it('lets a hand that ends at the deal be seen before the result', () => {
    const r = settled(['As', 'Kd'], ['9h', '7c'], 'blackjack', 250)
    expect(framesFor(r, 'deal')[0]).toMatchObject({ dealerShown: 1, pauseMs: PAUSE.deal })
  })

  it('turns a big bet’s risky card slowly, as the site does', () => {
    const r = settled(['Ts', '3d', '9c'], ['7h', 'Tc'], 'bust', 0, {
      slowReveal: true,
      moves: [{ hand: 0, move: 'hit' }],
    })
    const frames = framesFor(r, 'hit')
    expect(frames[0]).toEqual({
      dealerShown: 1,
      playerCardDown: true,
      final: false,
      pauseMs: PAUSE.slowCard,
    })
    // The hand has bust: nothing waits on the hole card, so it turns at the usual pace.
    expect(frames[1]).toMatchObject({
      dealerShown: 1,
      playerCardDown: false,
      pauseMs: PAUSE.hole,
    })

    const down = table(r, { frame: frames[0], move: 'hit' })
    expect(texts(down)[2]).toContain('[Ts] [3d] [back]')
    expect(texts(down)[2]).not.toContain('9c')
    expect(texts(down).at(-1)).toContain('The card turns over…')
    expect(buttons(down)).toEqual([])
  })

  it('turns a big bet’s hole card slowly only while a hand waits on it', () => {
    const waiting = settled(['Ts', '8d'], ['7h', 'Tc'], 'win', 200, { slowReveal: true })
    expect(framesFor(waiting, 'stand')[0]).toMatchObject({ pauseMs: PAUSE.slowHole })

    const small = settled(['Ts', '8d'], ['7h', 'Tc'], 'win', 200)
    expect(framesFor(small, 'stand')[0]).toMatchObject({ pauseMs: PAUSE.hole })

    const bust = settled(['Ts', '6d', 'Kc'], ['7h', 'Tc'], 'bust', 0, {
      slowReveal: true,
      moves: [{ hand: 0, move: 'hit' }],
    })
    // A hard 16's card is risky too: it turns slowly, then the hole card does not.
    expect(framesFor(bust, 'hit').map((frame) => frame.pauseMs)).toEqual([
      PAUSE.slowCard,
      PAUSE.hole,
      0,
    ])

    const split = round(
      {
        hands: [
          hand(['8s', '7d', 'Kc'], { done: true, result: 'bust', payout: 0 }),
          hand(['8h', 'Td'], { done: true, result: 'win', payout: 200 }),
        ],
        active: null,
        dealer: ['7h', 'Tc'],
        moves: [
          { hand: 0, move: 'split' },
          { hand: 0, move: 'hit' },
          { hand: 1, move: 'stand' },
        ],
        slowReveal: true,
      },
      { status: 'settled', stake: 200, payout: 200, steps: 4 },
    )
    // One split hand has bust, the other still waits on the hole card.
    expect(framesFor(split, 'stand')[0]).toMatchObject({ pauseMs: PAUSE.slowHole })
  })

  it('never turns a soft hand’s card slowly: one card cannot bust it', () => {
    const r = settled(['As', '6d', '9c'], ['7h', 'Tc'], 'lose', 0, {
      slowReveal: true,
      moves: [{ hand: 0, move: 'hit' }],
    })
    expect(framesFor(r, 'hit')[0]?.playerCardDown).toBe(false)
  })
})

describe('the table', () => {
  it('shows an open hand with the hole card down and the moves the rules allow', () => {
    const r = round({ hands: [hand(['9s', '5d'])], dealer: ['7h'] })
    const view = table(r)
    expect(view.components[0]?.accent_color).toBe(ACCENT.play)
    expect(texts(view)).toEqual([
      '### 🃏 Blackjack · Tyton',
      'Dealer **7**\n## [7h] [back]',
      'Tyton **14**\n## [9s] [5d]',
      '-# Bet 100 · 900 left',
    ])
    const [hit, stand, double] = buttons(view)
    expect(buttons(view).map((b) => b.label)).toEqual(['Hit', 'Stand', 'Double'])
    expect(hit.style).toBe(ButtonStyle.Primary)
    expect(stand.style).toBe(ButtonStyle.Secondary)
    expect(double.disabled).toBe(false)
    expect(parseButtonId(hit.custom_id)).toEqual({
      kind: 'move',
      move: 'hit',
      roundId: 42,
      steps: 1,
      ownerId: OWNER,
    })
  })

  it('says the dealer checked for blackjack, and offers a split on a pair', () => {
    const r = round({ hands: [hand(['8s', '8d'])], dealer: ['Ah'], peeked: true })
    const view = table(r)
    expect(texts(view)[1]).toBe('Dealer **1/11** · checked, no blackjack\n## [Ah] [back]')
    expect(buttons(view).map((b) => b.label)).toEqual(['Hit', 'Stand', 'Double', 'Split'])
  })

  it('greys out a double or a split the wallet cannot cover', () => {
    const r = round({ hands: [hand(['8s', '8d'])], dealer: ['6h'] })
    const view = table(r, { balance: 99 })
    const disabled = Object.fromEntries(buttons(view).map((b) => [b.label, b.disabled]))
    expect(disabled).toEqual({ Hit: false, Stand: false, Double: true, Split: true })
  })

  it('shows both hands after a split, with the one to play marked', () => {
    const r = round(
      {
        hands: [hand(['8s', '3d', 'Tc'], { done: true }), hand(['8d', '2c'])],
        active: 1,
        dealer: ['6h'],
        moves: [{ hand: 0, move: 'split' }],
      },
      { stake: 200 },
    )
    const [, , first, second] = texts(table(r))
    expect(first).toBe('Hand 1 **21** · 100 on it\n## [8s] [3d] [Tc]')
    expect(second).toBe('Hand 2 **10** · 100 on it · your move\n## [8d] [2c]')
  })

  it('marks an all-in bet', () => {
    const r = round({ hands: [hand(['9s', '5d'])], dealer: ['7h'] }, { allIn: true })
    expect(texts(table(r, { balance: 0 })).at(-1)).toBe('-# Bet 100 · **all in** · 0 left')
  })

  it('waits on the dealer’s turn without buttons', () => {
    const r = settled(['Ts', '8d'], ['7h', '5c', '7d'], 'lose', 0)
    const view = table(r, { frame: framesFor(r, 'stand')[0], move: 'stand' })
    expect(texts(view)[1]).toBe('Dealer **7**\n## [7h] [back]')
    expect(texts(view).at(-1)).toBe('Dealer’s turn…\n-# Bet 100 · 900 left')
    expect(buttons(view)).toEqual([])
  })

  it('keeps a win out of the balance until the dealer’s last card', () => {
    const r = settled(['Ts', '8d'], ['7h', '5c', 'Td'], 'win', 200)
    const pictures = framesFor(r, 'stand').map((frame) =>
      table(r, { frame, move: 'stand', balance: 1100 }),
    )
    for (const picture of pictures.slice(0, -1)) {
      expect(texts(picture).at(-1)).toBe('Dealer’s turn…\n-# Bet 100 · 900 left')
    }
    expect(texts(pictures.at(-1)!).at(-1)).toBe(
      '**Dealer bust on 22.** Tyton wins **100**.\n-# Balance 1,100',
    )
  })

  it('ends a loss in red, with the result in words and Deal again', () => {
    const view = table(settled(['Ts', '7d'], ['Th', '8c'], 'lose', 0))
    expect(view.components[0]?.accent_color).toBe(ACCENT.loss)
    expect(texts(view).at(-1)).toBe('**18 beats 17.** Tyton loses **100**.\n-# Balance 900')
    const [again] = buttons(view)
    expect(again.label).toBe('Deal again · 100')
    expect(again.style).toBe(ButtonStyle.Success)
    expect(again.disabled).toBe(false)
    expect(parseButtonId(again.custom_id)).toEqual({ kind: 'again', bet: 100, ownerId: OWNER })
  })

  it('ends a win in gold and a push in grey', () => {
    const won = table(settled(['As', 'Kd'], ['9h', '7c'], 'blackjack', 250), { balance: 1150 })
    expect(won.components[0]?.accent_color).toBe(ACCENT.win)
    expect(texts(won)[2]).toBe('Tyton **21** · blackjack\n## [As] [Kd]')
    expect(texts(won).at(-1)).toBe('**Blackjack.** Tyton wins **150**.\n-# Balance 1,150')

    const push = table(settled(['Ts', '8d'], ['9h', '9c'], 'push', 100))
    expect(push.components[0]?.accent_color).toBe(ACCENT.even)
    expect(texts(push).at(-1)).toBe('**Push on 18.** Tyton gets the **100** back.\n-# Balance 900')
  })

  it('greys out Deal again when the balance cannot cover the bet, and says how to get more', () => {
    const view = table(settled(['Ts', '7d'], ['Th', '8c'], 'lose', 0), { balance: 60 })
    expect(buttons(view)[0].disabled).toBe(true)
    expect(texts(view).at(-1)).toContain('not enough for another 100. .work earns more.')
    expect(
      buttons(table(settled(['Ts', '7d'], ['Th', '8c'], 'lose', 0), { balance: 5 }))[0].disabled,
    ).toBe(true)
  })

  it('puts a note under the title, and escapes the name', () => {
    const r = round({ hands: [hand(['9s', '5d'])], dealer: ['7h'] })
    const view = table(r, { name: '**Ty** @here', note: 'You still have this hand going.' })
    expect(texts(view)[0]).toBe(
      '### 🃏 Blackjack · \\*\\*Ty\\*\\* \\@here\n-# You still have this hand going.',
    )
  })

  it('stays inside Discord’s limits with the most a table can hold', () => {
    const long: Card[] = ['As', 'Ah', 'Ad', 'Ac', '2s', '2h', '2d', '2c', '3s', '3h', '3d']
    const r = round(
      {
        hands: [
          hand(long, { done: true }),
          hand([...long].reverse(), { doubled: true, stake: 200 }),
        ],
        active: 1,
        dealer: ['6h', 'As', 'Ad', 'Ah', 'Ac', '2s', '2h', '2d'],
        moves: [{ hand: 0, move: 'split' }],
      },
      { stake: 300, allIn: true },
    )
    const emoji: CardText = (card) => `<:c1_${card}:${'9'.repeat(20)}>`
    const view = table(r, {
      cards: emoji,
      name: '*'.repeat(32),
      note: 'You still have this hand going.',
    })
    expect(componentCount(view)).toBeLessThanOrEqual(40)
    expect(textLength(view)).toBeLessThanOrEqual(4000)
  })
})

describe('taking the buttons off', () => {
  it('keeps the result and drops every row of buttons', () => {
    const view = table(settled(['Ts', '7d'], ['Th', '8c'], 'lose', 0))
    const bare = withoutButtons(view.components)
    expect(buttons(bare)).toEqual([])
    expect(texts(bare)).toEqual(texts(view))
    expect(bare.flags).toBe(view.flags)
  })
})

describe('work and balance', () => {
  const result: IncomeResult = {
    command: 'work',
    outcome: 'paid',
    amount: 4,
    drawn: 4,
    line: 'You parked cars for the high rollers.',
    readyAt: '2026-12-01T03:05:00.000Z',
    posted: false,
  }

  it('retells the work line about the member, with what it paid and when it is ready again', () => {
    const view = workView(result, 1004, 'Ty**ton**')
    expect(view.components[0]?.accent_color).toBe(ACCENT.win)
    expect(texts(view)).toEqual([
      '💼 **Ty\\*\\*ton\\*\\*** parked cars for the high rollers. **+4**',
      '-# Work again <t:1796094300:R> · Balance 1,004',
    ])
  })

  it('keeps a line without "you" whole, after the name', () => {
    const view = workView({ ...result, line: 'Shift done.' }, 1004, 'Tyton')
    expect(texts(view)[0]).toBe('💼 **Tyton** · Shift done. **+4**')
  })

  it('shows the wallet, the vault, the rank and the place', () => {
    const view: DiscordBalance = {
      userId: 'u1',
      displayName: 'Tyton',
      balance: 1250,
      vault: 300,
      tier: 'silver',
      place: 2,
      players: 7,
      season: { name: 'Test season', endsAt: '2026-12-31T00:00:00.000Z', over: false },
    }
    expect(balanceView(view).components[0]?.accent_color).toBe(TIER_COLORS.silver)
    expect(texts(balanceView(view))).toEqual([
      '👛 **Tyton** has **1,250 chips**',
      '-# Vault 300 · Silver rank · 2nd of 7 · Test season ends <t:1798675200:R>',
    ])
    const over = balanceView({ ...view, balance: 1, season: { ...view.season, over: true } })
    expect(texts(over)).toEqual([
      '👛 **Tyton** has **1 chip**',
      '-# Vault 300 · Silver rank · 2nd of 7 · Test season has ended',
    ])
  })

  it('lists the commands in the casino’s own words', () => {
    const help = texts(helpView({ ...DEFAULT_SETTINGS, minBet: 10 })).join('\n')
    expect(help).toContain('`.bj 100`')
    expect(help).toContain('from 10.')
    expect(help).toContain('`.work`')
    expect(help).toContain('`.bal`')
    expect(help).toContain('`.slut` Slut')

    const renamed = texts(
      helpView({
        ...DEFAULT_SETTINGS,
        prefix: '!',
        hustleName: 'Hustle',
        words: { ...DEFAULT_SETTINGS.words, bj: ['blackjack'], hustle: ['hustle'] },
      }),
    ).join('\n')
    expect(renamed).toContain('`!blackjack 100`')
    expect(renamed).toContain('`!hustle` Hustle')
    expect(renamed).not.toMatch(/`\.[a-z]/)
  })
})

describe('what Discord accepts', () => {
  /** Every picture of a hand, as the bot would post it. */
  const pictures = (
    r: RoundView<BlackjackDetail>,
    move: Move | 'deal',
    extra: Partial<Parameters<typeof tableView>[0]> = {},
  ) => framesFor(r, move).map((frame) => table(r, { frame, move, ...extra }))

  it('passes discord.js’s own checks on every component of every message', () => {
    const emoji: CardText = (card) => `<:c1_${card}:${'9'.repeat(19)}>`
    const long: Card[] = ['As', 'Ah', 'Ad', 'Ac', '2s', '2h', '2d', '2c', '3s', '3h', '3d']
    const lost = table(settled(['Ts', '7d'], ['Th', '8c'], 'lose', 0))
    const balance: DiscordBalance = {
      userId: 'u1',
      displayName: 'Tyton',
      balance: 1250,
      vault: 0,
      tier: 'base',
      place: 1,
      players: 1,
      season: { name: 'Test season', endsAt: '2026-12-31T00:00:00.000Z', over: false },
    }
    const work: IncomeResult = {
      command: 'work',
      outcome: 'paid',
      amount: 4,
      drawn: 4,
      line: 'You parked cars for the high rollers.',
      readyAt: '2026-12-01T03:05:00.000Z',
      posted: false,
    }
    const payloads: Payload[] = [
      ...pictures(round({ hands: [hand(['9s', '5d'])], dealer: ['7h'] }), 'deal'),
      ...pictures(round({ hands: [hand(['8s', '8d'])], dealer: ['Ah'], peeked: true }), 'deal', {
        cards: emoji,
        note: 'You still have this hand going.',
      }),
      ...pictures(settled(['Ts', '7d'], ['7h', '5c', '2s', '4d'], 'lose', 0), 'stand'),
      ...pictures(settled(['As', 'Kd'], ['9h', '7c'], 'blackjack', 250), 'deal', { cards: emoji }),
      ...pictures(settled(['Ts', '8d'], ['9h', '9c'], 'push', 100), 'stand'),
      ...pictures(
        settled(['Ts', '3d', '9c'], ['7h', 'Tc'], 'bust', 0, {
          slowReveal: true,
          moves: [{ hand: 0, move: 'hit' }],
        }),
        'hit',
      ),
      ...pictures(settled(['Ts', '7d'], ['Th', '8c'], 'lose', 0), 'stand', { balance: 0 }),
      ...pictures(
        round(
          {
            hands: [hand(long, { done: true }), hand([...long].reverse(), { doubled: true })],
            active: 1,
            dealer: ['6h'],
            moves: [{ hand: 0, move: 'split' }],
          },
          { stake: 300, allIn: true },
        ),
        'split',
        { cards: emoji, name: '*'.repeat(32), balance: 0 },
      ),
      lost,
      withoutButtons(lost.components),
      workView(work, 1004, 'Tyton'),
      workView({ ...work, line: 'Shift done.' }, 1004, '**Ty**'),
      balanceView(balance),
      balanceView({ ...balance, season: { ...balance.season, over: true } }),
      helpView(DEFAULT_SETTINGS),
    ]
    expect(payloads.length).toBeGreaterThan(20)
    for (const payload of payloads) {
      expect(payload.flags).toBe(MessageFlags.IsComponentsV2)
      for (const component of payload.components) {
        expect(() => createComponentBuilder(component).toJSON()).not.toThrow()
      }
    }
  })

  it('has checks that refuse what Discord would refuse', () => {
    const empty = {
      type: ComponentType.Container,
      components: [{ type: ComponentType.TextDisplay, content: '' }],
    }
    expect(() => createComponentBuilder(empty as never).toJSON()).toThrow()
  })
})
