/**
 * The bot from a member's side (bot/handlers.ts), end to end: typed
 * commands and button clicks in a stand-in Discord (fake-discord.ts), the
 * bot's real casino client signing every request, and the real API and
 * database answering them. The shoe deals the cards a test stacks, so each
 * hand plays out exactly as described.
 *
 * What Tyton asked for (Dec 1, 2026) is checked here: one channel, one role,
 * everyone else ignored; typed commands never deleted, and .bj, .work and
 * .bal answered in public for good; each command and click timed into the
 * casino's log.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Context } from '@netlify/functions'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { cardAsText } from '../../../bot/cards.ts'
import { Casino } from '../../../bot/casino.ts'
import type { BotConfig } from '../../../bot/config.ts'
import { createHandlers } from '../../../bot/handlers.ts'
import { TimingLog } from '../../../bot/timing.ts'
import { parseButtonId } from '../../../bot/views.ts'
import type * as Rules from '../../../server/games/blackjack/rules.ts'
import { discordApi } from '../../../server/features/discord/api.ts'
import { economyApi } from '../../../server/features/economy/api.ts'
import { blackjackApi } from '../../../server/games/blackjack/api.ts'
import { db } from '../../../server/lib/db.ts'
import { ledgerMismatches } from '../../../server/lib/wallet.ts'
import type { TimingSample, TimingSummary } from '../../../shared/features/discord.ts'
import type { Card } from '../../../shared/games/blackjack.ts'
import { useTestDatabase } from '../../helpers/db.ts'
import { createSeason } from '../../helpers/fixtures.ts'
import { PREVIEW } from './bot-client.ts'
import { Channel, type Person } from './fake-discord.ts'

/** The cards the next draws take, before the shoe goes back to random ones. */
const stacked = vi.hoisted(() => ({ cards: [] as string[] }))

vi.mock('../../../server/games/blackjack/rules.ts', async (importOriginal) => {
  const real = await importOriginal<typeof Rules>()
  class StackedShoe extends real.Shoe {
    override draw(): Card {
      const card = stacked.cards.shift() as Card | undefined
      if (!card) return super.draw()
      this.remove(card)
      return card
    }
  }
  return { ...real, Shoe: StackedShoe }
})

const testDb = await useTestDatabase()

const SECRET = randomBytes(24).toString('hex')
const CHANNEL = '1100000000000000001'
const ROLE = '1200000000000000002'
const START = 1000n
const HINT_MS = 40

const person = (id: string, name: string, roles = [ROLE]): Person => ({
  id,
  username: name.toLowerCase(),
  displayName: name,
  roles,
})
const TYTON = person('412345678901234567', 'Tyton')
const ALICE = person('498765432109876543', 'Alice')
const BOB = person('433333333333333333', 'Bob')
const CAROL = person('444444444444444444', 'Carol')
const ERIN = person('466666666666666666', 'Erin')
const DAVE = person('477777777777777777', 'Dave')
const STRANGER = person('455555555555555555', 'Stranger', ['1299999999999999999'])

/** The next cards the shoe deals, in order. */
function stack(...cards: Card[]) {
  stacked.cards.push(...cards)
}

// ---------------------------------------------------------------- the casino, over a stand-in network

const APIS: Record<string, (req: Request, context: Context) => Promise<Response>> = {
  discord: discordApi,
  economy: economyApi,
  blackjack: blackjackApi,
}
/** Every call the bot made, as "METHOD /path". */
const calls: string[] = []
/** Paths the casino answers slowly, in milliseconds. */
const slow = new Map<string, number>()
const pending: Promise<unknown>[] = []

const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
  const request = new Request(url, init)
  const path = new URL(request.url).pathname
  calls.push(`${request.method} ${path}`)
  const wait = slow.get(path)
  if (wait) await sleep(wait)
  const api = APIS[path.split('/')[2] ?? '']
  if (!api) return new Response('Not found', { status: 404 })
  const context = {
    ip: '203.0.113.9',
    params: {},
    deploy: PREVIEW,
    waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
  } as unknown as Context
  return api(request, context)
}) as typeof fetch

const casino = new Casino({ url: 'https://casino.test', secret: SECRET, fetcher })
const saved: TimingSample[] = []
const timings = new TimingLog(async (samples) => {
  await casino.call('POST', '/api/discord/timings', { member: null, body: { samples } })
  saved.push(...samples)
}, 60_000)
const config: BotConfig = {
  token: 'not-used-here',
  secret: SECRET,
  casinoUrl: 'https://casino.test',
  channelId: CHANNEL,
  roleId: ROLE,
}
const deps = { config, casino, cards: cardAsText, timings, minBet: 10, hintMs: HINT_MS }
const bot = createHandlers({ ...deps, pause: async () => undefined })

let channel: Channel
let seasonId: number
const savedSecret = process.env.BOT_API_SECRET

beforeAll(async () => {
  process.env.BOT_API_SECRET = SECRET
  seasonId = await createSeason(testDb, START)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

beforeEach(async () => {
  process.env.BOT_API_SECRET = SECRET
  channel = new Channel(CHANNEL)
  calls.length = 0
  slow.clear()
  stacked.cards.length = 0
  await testDb.query(`delete from rate_limits`)
})

afterAll(async () => {
  await Promise.all(pending.splice(0))
  if (savedSecret === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = savedSecret
  expect(await ledgerMismatches(db(), seasonId)).toEqual([])
})

/** The round a hand's buttons play. */
function roundOf(post: { buttons: any[] }): number | null {
  for (const button of post.buttons) {
    const action = parseButtonId(button.custom_id)
    if (action?.kind === 'move') return action.roundId
  }
  return null
}

describe('a hand of blackjack', () => {
  it('deals to a member with the role, joining them to the casino on their first command', async () => {
    stack('9s', '7h', '5d')
    await bot.onMessage(channel.type(ERIN, '.bj 100'))

    expect(calls).toEqual([
      'POST /api/discord/blackjack/deal',
      'POST /api/discord/join',
      'POST /api/discord/blackjack/deal',
    ])
    const [player] = await testDb.query<{ display_name: string }>(
      `select display_name from users where discord_id = $1`,
      [ERIN.id],
    )
    expect(player?.display_name).toBe('Erin')

    const hand = channel.last
    expect(hand.replyTo).not.toBeNull()
    expect(hand.text).toBe(
      [
        '### Blackjack · Erin',
        'Dealer **7**\n## `7♥` `??`',
        'Erin **14**\n## `9♠` `5♦`',
        '-# Bet 100 · 900 left',
      ].join('\n'),
    )
    expect(hand.buttons.map((b) => b.label)).toEqual(['Hit', 'Stand', 'Double'])
  })

  it('plays out on its message: a click edits it, the dealer’s cards turn, and Deal again deals under it', async () => {
    stack('9s', '7h', '5d')
    await bot.onMessage(channel.type(TYTON, '.bj 100'))
    const hand = channel.last
    const versions = hand.versions.length

    // Stand: the hole card turns, the dealer stands on 17, and 17 beats 14.
    stack('Tc')
    const stand = channel.click(TYTON, hand, hand.button('Stand'))
    await bot.onInteraction(stand.interaction)
    expect(stand.answers).toEqual(['update', 'editReply'])
    const turned = hand.versions.slice(versions)
    expect(turned.map((v) => (v.components ? 'table' : 'other'))).toEqual(['table', 'table'])
    expect(hand.versions.at(-2) && JSON.stringify(hand.versions.at(-2))).toContain('Dealer’s turn…')
    expect(hand.text).toContain('Dealer **17**\n## `7♥` `10♣`')
    expect(hand.text).toContain('**17 beats 14.** Tyton loses **100**.\n-# Balance')
    expect(hand.buttons.map((b) => b.label)).toEqual(['Deal again · 100'])

    // Deal again: the old hand keeps its result and loses its button; the new hand goes under it.
    stack('8s', '6h', '8d')
    const before = channel.visible.length
    const again = channel.click(TYTON, hand, hand.button('Deal again'))
    await bot.onInteraction(again.interaction)
    expect(again.answers).toEqual(['update', 'followUp'])
    expect(hand.buttons).toEqual([])
    expect(hand.text).toContain('Tyton loses **100**')
    expect(channel.visible).toHaveLength(before + 1)
    const next = channel.last
    expect(next.text).toContain('Tyton **16**\n## `8♠` `8♦`')
    expect(next.buttons.map((b) => b.label)).toEqual(['Hit', 'Stand', 'Double', 'Split'])

    // .bj while that hand is open shows it again instead of dealing another.
    await bot.onMessage(channel.type(TYTON, '.bj 50'))
    const again2 = channel.last
    expect(again2).not.toBe(next)
    expect(again2.text).toContain('-# You still have this hand going.')
    expect(roundOf(again2)).toBe(roundOf(next))

    // Two fast clicks on Stand play one move; the second is answered and changes nothing.
    stack('Kc', '5s')
    const calls0 = calls.length
    const first = channel.click(TYTON, next, next.button('Stand'))
    const second = channel.click(TYTON, next, next.button('Stand'))
    await Promise.all([bot.onInteraction(first.interaction), bot.onInteraction(second.interaction)])
    expect(first.answers).toEqual(['update', 'editReply', 'editReply'])
    expect(second.answers).toEqual(['deferUpdate'])
    expect(calls.slice(calls0)).toEqual(['POST /api/discord/blackjack/move'])
    expect(next.text).toContain('Dealer **21**\n## `6♥` `K♣` `5♠`')
    expect(next.text).toContain('**21 beats 16.** Tyton loses **100**.')

    // The copy posted by .bj 50 is out of date now: a click on it shows how the hand ended.
    const stale = channel.click(TYTON, again2, again2.button('Hit'))
    await bot.onInteraction(stale.interaction)
    expect(stale.answers).toEqual(['update'])
    expect(again2.text).toContain('**21 beats 16.** Tyton loses **100**.')
    expect(again2.text).not.toContain('You still have this hand going.')
    expect(again2.buttons.map((b) => b.label)).toEqual(['Deal again · 100'])
  })

  it('shows a hand played on the site as it ended, and says so only when it is long gone', async () => {
    stack('9s', '7h', '5d')
    await bot.onMessage(channel.type(DAVE, '.bj 50'))
    const hand = channel.last
    const hit = hand.button('Hit')
    const action = parseButtonId(hit.custom_id)
    if (action?.kind !== 'move') throw new Error('No move on the hand')

    // Dave stands on the site: the hole card makes the dealer 17, and 17 beats 14.
    stack('Tc')
    await casino.call('POST', '/api/blackjack/move', {
      member: { id: DAVE.id, username: 'dave', displayName: 'Dave' },
      body: { move: 'stand', roundId: action.roundId, steps: action.steps },
      key: randomUUID(),
    })

    const late = channel.click(DAVE, hand, hit)
    await bot.onInteraction(late.interaction)
    expect(late.answers).toEqual(['update'])
    expect(hand.text).toContain('**17 beats 14.** Dave loses **50**.')
    expect(hand.buttons.map((b) => b.label)).toEqual(['Deal again · 50'])

    // A click on a hand the table no longer lists answers Dave alone.
    await testDb.query(
      `update game_rounds set settled_at = now() - interval '1 day' where id = $1`,
      [action.roundId],
    )
    const gone = channel.click(DAVE, hand, hit)
    await bot.onInteraction(gone.interaction)
    expect(gone.answers).toEqual(['reply (only them)'])
    expect(channel.whispersTo(DAVE).at(-1)?.text).toBe('That hand is over. Deal a new one.')
  })

  it('tells Discord to wait when the casino is slow, then shows the table', async () => {
    const patient = createHandlers({ ...deps, pause: async () => undefined, deferAfterMs: 5 })
    stack('Ts', '7h', '6d')
    await patient.onMessage(channel.type(ALICE, '.bj 100'))
    const hand = channel.last

    // Hit to 21: the hand stands by itself, and the dealer's 17 loses to it.
    stack('5c', 'Tc')
    slow.set('/api/discord/blackjack/move', 80)
    const hit = channel.click(ALICE, hand, hand.button('Hit'))
    await patient.onInteraction(hit.interaction)
    expect(hit.answers).toEqual(['deferUpdate', 'editReply', 'editReply'])
    expect(hit.firstAnswerMs).toBeLessThan(3000)
    expect(hand.text).toContain('**21 beats 17.** Alice wins **100**.')
  })
})

describe('a slow casino on a typed command', () => {
  it('shows the bot typing until the reply is in', async () => {
    const typist = createHandlers({ ...deps, pause: async () => undefined, typingAfterMs: 5 })
    slow.set('/api/discord/balance', 60)
    await typist.onMessage(channel.type(TYTON, '.bal'))
    expect(channel.events).toEqual(['typing', 'post'])
    expect(channel.last.text).toContain('**Tyton** has')
  })

  it('never shows typing after the reply, while a hand’s pictures play out', async () => {
    // The typing timer outlasts a quick deal, and the pictures outlast the timer.
    const typist = createHandlers({ ...deps, pause: () => sleep(250), typingAfterMs: 150 })
    stack('As', '9h', 'Kd', '7c')
    await typist.onMessage(channel.type(TYTON, '.bj 50'))
    // Typing may come before the reply if the deal was slow, never after it.
    expect(channel.events.slice(channel.events.indexOf('post'))).toEqual(['post'])
    expect(channel.last.text).toContain('**Blackjack.**')
  })
})

describe('who the bot answers', () => {
  it('ignores members without the role, other channels and other bots', async () => {
    await bot.onMessage(channel.type(STRANGER, '.bj 100'))
    await bot.onMessage(channel.type(STRANGER, '.bal'))
    await bot.onMessage(new Channel('1100000000000000999').type(TYTON, '.bal'))
    await bot.onMessage(channel.type(TYTON, '.bal', { bot: true }))
    expect(channel.posts).toEqual([])
    expect(calls).toEqual([])
  })

  it('lets only the member whose hand it is press its buttons', async () => {
    stack('9s', '7h', '5d')
    await bot.onMessage(channel.type(CAROL, '.bj 100'))
    const hand = channel.last
    const shown = hand.versions.length
    calls.length = 0

    const stranger = channel.click(STRANGER, hand, hand.button('Hit'))
    await bot.onInteraction(stranger.interaction)
    expect(stranger.answers).toEqual(['deferUpdate'])

    const alice = channel.click(ALICE, hand, hand.button('Hit'))
    await bot.onInteraction(alice.interaction)
    expect(alice.answers).toEqual(['reply (only them)'])
    expect(channel.whispersTo(ALICE).at(-1)?.text).toBe(
      `That is <@${CAROL.id}>’s hand. Deal your own with .bj 100.`,
    )

    expect(hand.versions).toHaveLength(shown)
    expect(calls).toEqual([])
  })
})

describe('work, balance and hints', () => {
  it('answers .work and .bal in public for good, and lets hints go after a while', async () => {
    const work = channel.type(BOB, '.work')
    await bot.onMessage(work)
    const paid = channel.last
    expect(paid.text).toMatch(
      /^\*\*Bob\*\* .+ \*\*\+\d+\*\*\n-# Work again <t:\d+:R> · Balance [\d,]+$/,
    )

    await bot.onMessage(channel.type(BOB, '.w'))
    const cooldown = channel.last
    expect(cooldown.text).toMatch(/^Work is ready again <t:\d+:R>\.$/)

    await bot.onMessage(channel.type(BOB, '.bal'))
    const balance = channel.last
    expect(balance.text).toMatch(
      /^\*\*Bob\*\* has \*\*[\d,]+ chips\*\*\n-# Vault 0 · Base rank · \d+(st|nd|rd|th) of \d+ · Test season ends <t:\d+:R>$/,
    )

    await bot.onMessage(channel.type(BOB, '.bj'))
    const howTo = channel.last
    expect(howTo.text).toBe('Type a bet after .bj, like .bj 100, .bj half or .bj all.')

    await bot.onMessage(channel.type(BOB, '.wrok'))
    const typo = channel.last
    expect(typo.text).toBe('There is no .wrok. Did you mean .work?')

    await bot.onMessage(channel.type(BOB, '.bj 1000000'))
    const broke = channel.last
    expect(broke.text).toMatch(/^You only have [\d,]+ chips\.$/)

    await bot.onMessage(channel.type(BOB, '.play some song'))
    expect(channel.last).toBe(broke)

    await sleep(HINT_MS * 2)
    expect(channel.visible).toEqual([paid, balance])
    for (const post of [cooldown, howTo, typo, broke]) expect(post.deleted).toBe(true)
  })
})

describe('the timing log', () => {
  it('times every command and click, and sends the times to the casino', async () => {
    stack('9s', '7h', '5d', 'Tc')
    await bot.onMessage(channel.type(TYTON, '.bj 25'))
    const hand = channel.last
    await bot.onInteraction(channel.click(TYTON, hand, hand.button('Stand')).interaction)
    await bot.onMessage(channel.type(TYTON, '.bal'))
    await timings.flush()

    const names = new Set(saved.map((s) => `${s.kind} ${s.name}`))
    for (const name of [
      'command bj',
      'button stand',
      'command bal',
      'button again',
      'command work',
    ])
      expect(names, name).toContain(name)
    expect(saved.some((s) => s.name === 'hit' && s.deferred)).toBe(true)
    expect(new Set(saved.map((s) => s.outcome))).toEqual(
      new Set(['ok', 'round_open', 'cooldown', 'bad_bet', 'no_round']),
    )
    for (const sample of saved) {
      expect(sample.totalMs, `${sample.name} total`).toBeGreaterThanOrEqual(0)
      expect(sample.totalMs).toBeLessThan(30_000)
    }
    // A finished hand's dealer reveal is counted apart from the answer.
    expect(saved.some((s) => s.name === 'stand' && s.revealMs !== null)).toBe(true)

    const summary = await casino.call<TimingSummary>('GET', '/api/discord/timings', {
      member: { id: TYTON.id, username: 'tyton', displayName: 'Tyton' },
    })
    expect(summary.all.count).toBe(saved.length)
  })
})
