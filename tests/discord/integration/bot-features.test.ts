/**
 * The full bot from a member's side (bot/handlers.ts and every feature),
 * end to end: typed commands, buttons and forms in a stand-in Discord
 * (fake-discord.ts), the bot's real casino client signing every request,
 * and the real Discord function and database answering them.
 *
 * Blackjack, the first commands and the timing log are in
 * bot-handlers.test.ts. Here: income, the vault, steals and the private
 * shop, standings, the coin flip, the shared roulette wheel, help, the
 * casino's news and drops in the channel, and the casino's own command words.
 * Outcomes the server draws at random (a coin, a ball, a steal) are checked
 * for their shape, whichever way they went.
 */
import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BotConfig } from '../../../bot/config.ts'
import { textEmojis } from '../../../bot/emojis.ts'
import { createHandlers, type Deps } from '../../../bot/handlers.ts'
import { TimingLog } from '../../../bot/timing.ts'
import { forgetMoments } from '../../../server/features/season/moments.ts'
import { db } from '../../../server/lib/db.ts'
import { ledgerMismatches } from '../../../server/lib/wallet.ts'
import { useTestDatabase } from '../../helpers/db.ts'
import { createPlayer, createSeason, fundWallet } from '../../helpers/fixtures.ts'
import { fakeCasino, person, Timers } from './bot-harness.ts'
import { Channel, type Posted } from './fake-discord.ts'

const testDb = await useTestDatabase()

const SECRET = randomBytes(24).toString('hex')
const CHANNEL = '1100000000000000001'
const ROLE = '1200000000000000002'
const START = 1000n
const HINT_MS = 40

const member = (id: string, name: string) => person(id, name, [ROLE])
const TYTON = member('412345678901234567', 'Tyton')
const ALICE = member('498765432109876543', 'Alice')
const BOB = member('433333333333333333', 'Bob')
const CAROL = member('444444444444444444', 'Carol')
const DAVE = member('477777777777777777', 'Dave')
const ERIN = member('466666666666666666', 'Erin')
const FRANK = member('488888888888888888', 'Frank')
const GINA = member('411111111111111111', 'Gina')

const { calls, answered, pending, casino } = fakeCasino(SECRET)
const timings = new TimingLog(async () => undefined, 60_000)
const config: BotConfig = {
  token: 'not-used-here',
  secret: SECRET,
  casinoUrl: 'https://casino.test',
  channelId: CHANNEL,
  roleId: ROLE,
}

let timers: Timers
let channel: Channel
let seasonId: number
const savedSecret = process.env.BOT_API_SECRET

/** The bot, with no news and no settings asks unless a test wants them. */
function makeBot(extra: Partial<Deps> = {}) {
  return createHandlers({
    config,
    casino,
    emojis: textEmojis,
    timings,
    minBet: 10,
    hintMs: HINT_MS,
    pause: async () => undefined,
    later: timers.later,
    newsEveryMs: null,
    settingsEveryMs: null,
    repostEveryMs: 0,
    ...extra,
  })
}
let bot: ReturnType<typeof makeBot>

beforeAll(async () => {
  process.env.BOT_API_SECRET = SECRET
  seasonId = await createSeason(testDb, START)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

beforeEach(async () => {
  process.env.BOT_API_SECRET = SECRET
  timers = new Timers()
  channel = new Channel(CHANNEL)
  bot = makeBot()
  calls.length = 0
  await testDb.query(`delete from rate_limits`)
})

afterAll(async () => {
  await Promise.all(pending.splice(0))
  if (savedSecret === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = savedSecret
  expect(await ledgerMismatches(db(), seasonId)).toEqual([])
})

/** A member types a command; the bot answers it. */
async function say(who: typeof TYTON, text: string, handlers = bot): Promise<Posted> {
  await handlers.onMessage(channel.type(who, text))
  return channel.posts.at(-1)!
}

/** A member presses a button; the bot answers it. */
async function press(who: typeof TYTON, post: Posted, label: string, handlers = bot) {
  const click = channel.click(who, post, post.button(label))
  await handlers.onInteraction(click.interaction)
  return click
}

async function playerId(who: typeof TYTON): Promise<string> {
  const [row] = await testDb.query<{ id: string }>(`select id from users where discord_id = $1`, [
    who.id,
  ])
  if (!row) throw new Error(`${who.displayName} has not played`)
  return row.id
}

async function walletOf(who: typeof TYTON): Promise<{ balance: number; vault: number }> {
  const [row] = await testDb.query<{ balance: string; vault: string }>(
    `select balance, vault from wallets where season_id = $1 and user_id = $2`,
    [seasonId, await playerId(who)],
  )
  return { balance: Number(row!.balance), vault: Number(row!.vault) }
}

// ---------------------------------------------------------------- income

describe('income', () => {
  it('posts work, the third command and crime for everyone, with when each is ready again', async () => {
    const work = await say(BOB, '.work')
    expect(work.text).toMatch(
      /^💼 \*\*Bob\*\* .+ \*\*\+\d+\*\*\n-# Work again <t:\d+:R> · Balance [\d,]+$/,
    )

    const hustle = await say(BOB, '.slut')
    expect(hustle.replyTo).not.toBeNull()
    expect(hustle.text).toMatch(/^💋 .+\*\*(\+|−)[\d,]+\*\*\n-# Slut again <t:\d+:R>/)

    const crime = await say(BOB, '.crime')
    expect(crime.text).toMatch(/🚨 .+\*\*(\+|−)[\d,]+\*\*\n-# Crime again <t:\d+:R>/)

    const again = await say(BOB, '.crime')
    expect(again.text).toMatch(/^🚨 Crime is ready again <t:\d+:R>\.$/)
    await sleep(HINT_MS * 2)
    expect(again.deleted).toBe(true)
    expect([work, hustle, crime].every((post) => !post.deleted)).toBe(true)
  })

  it('collects the streak bonus once a day, and says when there is nothing to collect', async () => {
    const collected = await say(CAROL, '.collect')
    expect(collected.text).toMatch(
      /^💵 \*\*Carol\*\* collected \*\*\+[\d,]+\*\*: .*the day 1 streak bonus [\d,]+\.\n-# 🔥 Day 1 streak · tomorrow \+[\d,]+ · Base rank pays [\d,]+ a day · Balance [\d,]+$/,
    )
    const nothing = await say(CAROL, '.collect')
    expect(nothing.text).toMatch(/^Nothing to collect yet\./)
  })
})

// ---------------------------------------------------------------- the vault and steals

describe('the vault', () => {
  it('locks chips away and takes them out, one move a day, and asks for an amount', async () => {
    const how = await say(DAVE, '.dep')
    expect(how.text).toBe('Type an amount after .dep, like .dep 500, .dep half or .dep max.')

    const locked = await say(DAVE, '.dep 100')
    expect(locked.text).toBe(
      '🔒 **Dave** locked **100** in the vault, safe from steals.\n-# Wallet 900 · Vault 100 · One vault move a day',
    )
    expect(await walletOf(DAVE)).toEqual({ balance: 900, vault: 100 })

    const twice = await say(DAVE, '.with 50')
    expect(twice.text).toMatch(/^You already moved chips in or out of your vault today\./)
    expect(await walletOf(DAVE)).toEqual({ balance: 900, vault: 100 })
  })
})

describe('steals', () => {
  it('lists who can be robbed with a button each, and a button press steals', async () => {
    // Everyone here has played, so everyone is on the list. Frank is ahead, so a steal takes more.
    await say(ERIN, '.bal')
    await say(FRANK, '.bal')
    await fundWallet(seasonId, await playerId(FRANK), 2000n)
    const list = await say(ERIN, '.rob')
    expect(list.text).toMatch(
      /^### 🦹 Who to rob · Erin\n-# 2 attempts left today · a steal works 55% of the time, unless a shield stops it/,
    )
    expect(list.text).toMatch(/\*\*Frank\*\* · wallet 3,000 · a steal takes \*\*\d+\*\*/)
    expect(list.text).not.toMatch(/Erin · wallet/)
    const rob = list.button('Rob Frank')
    expect(rob.custom_id).toBe(`rob:${await playerId(FRANK)}:${ERIN.id}`)

    // Only Erin can press her list's buttons.
    const other = await press(FRANK, list, 'Rob Frank')
    expect(other.answers).toEqual(['reply (only them)'])
    expect(channel.whispersTo(FRANK).at(-1)?.text).toBe(
      'Those are someone else’s targets. Pick your own with .rob.',
    )

    const stole = await press(ERIN, list, 'Rob Frank')
    expect(stole.answers).toEqual(['update'])
    expect(list.text).toMatch(
      /^(🦹 \*\*Erin\*\* robbed \*\*Frank\*\*|🚓 \*\*Erin\*\* tried to rob \*\*Frank\*\*|🛡️ \*\*Frank\*\*’s shield)/,
    )
    expect(list.buttons).toEqual([])

    // The day's attempt is spent: the next steal is refused, in the casino's words.
    const spent = await say(ERIN, '.rob @frank')
    expect(spent.text).not.toMatch(/^(🦹|🚓|🛡️)/)
    await sleep(HINT_MS * 2)
    expect(spent.deleted).toBe(true)
  })

  it('steals from a player named or mentioned, and never from yourself or a stranger', async () => {
    await say(GINA, '.bal')
    await say(ALICE, '.bal')
    await fundWallet(seasonId, await playerId(ALICE), 2000n)
    expect((await say(GINA, '.rob gina')).text).toBe('You cannot rob yourself.')
    expect((await say(GINA, '.rob <@455555555555555555>')).text).toBe(
      '<@455555555555555555> has not played in the casino yet.',
    )
    // The bot has just heard the season's players, so the steal asks the casino once.
    calls.length = 0
    const steal = await say(GINA, `.rob <@${ALICE.id}>`)
    expect(steal.replyTo).not.toBeNull()
    expect(steal.text).toMatch(/^(🦹|🚓|🛡️) /)
    expect(steal.text).toContain('Alice')
    expect(calls).toEqual(['POST /api/discord/heist/steal'])
  })

  it('asks the casino for the players again when a name is not on the list it has', async () => {
    const bot = makeBot()
    await say(ERIN, '.bal', bot)
    // Heard of nobody called Zed yet: the bot asks for the list as it is now before saying so.
    calls.length = 0
    const nobody = await say(ERIN, '.rob zed', bot)
    expect(nobody.text).toBe('Nobody called zed is playing this season.')
    expect(calls).toEqual(['GET /api/discord/players'])
  })
})

describe('the shop', () => {
  it('opens for the member alone, and a purchase answers on the shop itself', async () => {
    const door = await say(TYTON, '.shop')
    expect(door.text).toBe(
      '🛒 **Tyton**, your shop is open: shields, an extra steal attempt and the next rank.\n-# Only you see what is inside.',
    )

    const peek = await press(ALICE, door, 'Open my shop')
    expect(peek.answers).toEqual(['reply (only them)'])
    expect(channel.whispersTo(ALICE).at(-1)?.text).toBe(
      'That is someone else’s shop. Open your own with .shop.',
    )

    const open = await press(TYTON, door, 'Open my shop')
    expect(open.answers).toEqual(['reply (only them)'])
    const shop = channel.whispersTo(TYTON).at(-1)!
    expect(shop.text).toMatch(
      /^### 🛒 Shop · Tyton\n-# Only you see this · Wallet [\d,]+ · Base rank/,
    )
    expect(shop.text).toContain('🛡️ **Shield charge** · ')
    expect(shop.text).toContain('You hold 0 of 2')
    expect(shop.text).toContain('🎯 **Extra steal attempt** · ')
    expect(shop.text).toContain('⭐ **Bronze rank** · ')
    expect(shop.buttons.map((b) => b.label.split(' · ')[0])).toEqual([
      'Shield',
      'Attempt',
      'Bronze',
    ])

    const before = (await walletOf(TYTON)).balance
    const bought = await press(TYTON, shop, 'Shield')
    expect(bought.answers).toEqual(['update'])
    expect(shop.text).toMatch(/🛡️ Bought a shield charge for \*\*[\d,]+\*\*\. You hold 1\./)
    expect(shop.text).toContain('You hold 1 of 2')
    expect((await walletOf(TYTON)).balance).toBeLessThan(before)
    // Nobody else saw any of it: in public, only the door, and the welcome Tyton's first call brought.
    expect(channel.visible.map((post) => post.text.split('\n')[0])).toEqual([
      door.text.split('\n')[0],
      '### 👋 Welcome to Anzul Casino, Tyton',
    ])
  })
})

// ---------------------------------------------------------------- double clicks

describe('a double click', () => {
  /** Two presses of one button before the first is answered, as a double click sends them. */
  async function twice(who: typeof TYTON, post: Posted, label: string) {
    const first = channel.click(who, post, post.button(label))
    const second = channel.click(who, post, post.button(label))
    await Promise.all([bot.onInteraction(first.interaction), bot.onInteraction(second.interaction)])
    return [first, second] as const
  }

  async function ledgerRows(who: typeof TYTON, reason: string): Promise<number> {
    const [row] = await testDb.query<{ n: number }>(
      `select count(*)::int as n from ledger where season_id = $1 and user_id = $2 and reason = $3`,
      [seasonId, await playerId(who), reason],
    )
    return row?.n ?? 0
  }

  it('buys one shield, not two', async () => {
    const door = await say(CAROL, '.shop')
    await press(CAROL, door, 'Open my shop')
    const shop = channel.whispersTo(CAROL).at(-1)!
    const [first, second] = await twice(CAROL, shop, 'Shield')
    expect(first.answers).toEqual(['update'])
    expect(second.answers).toEqual(['deferUpdate'])
    expect(await ledgerRows(CAROL, 'shield_purchase')).toBe(1)
    expect(shop.text).toContain('You hold 1 of 2')
    // A press after the first is answered buys again, as it should.
    await press(CAROL, shop, 'Shield')
    expect(await ledgerRows(CAROL, 'shield_purchase')).toBe(2)
  })

  it('tries one steal, and says nothing twice', async () => {
    await say(DAVE, '.bal')
    await say(ERIN, '.bal')
    await fundWallet(seasonId, await playerId(ERIN), 3000n)
    const list = await say(DAVE, '.rob')
    const [first, second] = await twice(DAVE, list, 'Rob Erin')
    expect(first.answers).toEqual(['update'])
    expect(second.answers).toEqual(['deferUpdate'])
    const [row] = await testDb.query<{ n: number }>(
      `select count(*)::int as n from steals where season_id = $1 and thief_id = $2`,
      [seasonId, await playerId(DAVE)],
    )
    expect(row?.n).toBe(1)
    expect(channel.whispersTo(DAVE)).toEqual([])
  })

  it('flips the coin once', async () => {
    const flips = async () => {
      const [row] = await testDb.query<{ n: number }>(
        `select count(*)::int as n from game_rounds where season_id = $1 and user_id = $2 and game = 'coinflip'`,
        [seasonId, await playerId(FRANK)],
      )
      return row?.n ?? 0
    }
    const coin = await say(FRANK, '.flip 30 heads')
    expect(await flips()).toBe(1)
    const [first, second] = await twice(FRANK, coin, 'Tails')
    expect(first.answers).toEqual(['update', 'editReply'])
    expect(second.answers).toEqual(['deferUpdate'])
    expect(await flips()).toBe(2)
    expect(coin.text).toMatch(/Frank called \*\*tails\*\*/)
  })
})

// ---------------------------------------------------------------- standings

describe('standings', () => {
  it('shows the leaderboard, and anyone’s balance by name or mention', async () => {
    await say(TYTON, '.bal')
    await say(ALICE, '.bal')
    const board = await say(TYTON, '.lb')
    expect(board.text).toMatch(/^### 🏆 Leaderboard\n-# Test season ends <t:\d+:R>\n🥇 \*\*/)
    expect(board.text).toContain(' ◂ you')
    expect(board.text).toMatch(/-# Net worth: wallet and vault · \d+ players$/)

    const alice = await say(TYTON, `.bal <@${ALICE.id}>`)
    expect(alice.text).toMatch(
      /^👛 \*\*Alice\*\* has \*\*[\d,]+ chips\*\*\n-# Vault \d+ · Base rank/,
    )
    expect((await say(TYTON, '.bal ali')).text).toMatch(/^👛 \*\*Alice\*\* has/)
    expect((await say(TYTON, '.bal zed')).text).toBe('Nobody called zed is playing this season.')
  })
})

// ---------------------------------------------------------------- the coin flip

describe('the coin flip', () => {
  it('puts the coin up at once, lands it on the casino’s answer, and flips again from its buttons', async () => {
    const coin = await say(TYTON, '.flip 50 heads')
    // The coin went up before the casino answered, then landed on its answer.
    expect(coin.versions).toHaveLength(2)
    expect(JSON.stringify(coin.versions[0])).toContain(
      'Tyton calls **heads** for **50**… the coin is up.',
    )
    expect(coin.text).toMatch(
      /^### 🪙 Coin flip · Tyton\n## (👑 Heads|⭐ Tails)\nTyton called \*\*heads\*\* and (wins \*\*48\*\*|loses \*\*50\*\*)\.\n-# Balance [\d,]+$/,
    )
    expect(coin.buttons.map((b) => b.label)).toEqual(['Heads · 50', 'Tails · 50'])

    const again = await press(TYTON, coin, 'Tails')
    expect(again.answers).toEqual(['update', 'editReply'])
    expect(coin.text).toMatch(/Tyton called \*\*tails\*\* and (wins|loses)/)
    expect(coin.text).toMatch(/-# Balance [\d,]+ · [👑⭐]{2} (\+|−)?[\d,]+ over 2 flips$/u)

    const other = await press(ALICE, coin, 'Heads')
    expect(other.answers).toEqual(['reply (only them)'])
    expect(channel.whispersTo(ALICE).at(-1)?.text).toBe(
      `That is <@${TYTON.id}>’s coin. Flip your own with .flip 50 heads.`,
    )
  })

  it('remembers the side a member called, and explains a bet it cannot take', async () => {
    const first = await say(BOB, '.cf t 30')
    expect(first.text).toMatch(/Bob called \*\*tails\*\*/)
    const second = await say(BOB, '.cf 30')
    expect(second.text).toMatch(/Bob called \*\*tails\*\*/)

    expect((await say(BOB, '.cf')).text).toBe(
      'Type a bet after .cf, like .cf 50 heads or .cf t 100.',
    )
    expect((await say(BOB, '.cf h t 50')).text).toBe('Pick one: heads or tails.')
    expect((await say(BOB, '.cf 5 h')).text).toBe('The smallest bet is 10.')

    // The casino refuses: the coin comes down without a flip, and the reason goes after a while.
    const broke = await say(BOB, '.cf 1000000 h')
    expect(broke.text).toMatch(/^You only have [\d,]+ chips\.$/)
    expect(broke.buttons).toEqual([])
    await sleep(HINT_MS * 2)
    expect(broke.deleted).toBe(true)
  })
})

// ---------------------------------------------------------------- roulette

describe('roulette', () => {
  /** The shared round a card shows, from its buttons. */
  const spinOf = (card: Posted) => Number(card.button('Red').custom_id.split(':')[1])

  it('puts one card up for the round, takes everyone’s bets on it, and draws at the close', async () => {
    const opened = await say(TYTON, '.roulette 50 red')
    const card = opened
    expect(card.replyTo).not.toBeNull()
    expect(card.text).toMatch(
      /^### 🎡 Roulette · Round \d+\n-# Bets close <t:\d+:R>\. Each new bet moves it back a little\.\n\*\*Tyton\*\* 50 on Red\n-# 50 on the table · 1 player$/,
    )
    expect(card.buttons.map((b) => b.label)).toEqual(['Red', 'Black', 'Odd', 'Even', 'Other bet'])
    const spin = spinOf(card)

    // Another member's bet joins the round on the same card.
    await say(ALICE, '.rl 25 17, 25 odd')
    expect(channel.visible.filter((p) => p.text.includes('Roulette ·'))).toEqual([card])
    expect(card.text).toContain('**Tyton** 50 on Red\n**Alice** 25 on 17 · 25 on Odd')
    expect(card.text).toContain('-# 100 on the table · 2 players')

    // A quick button asks how much in a form, and the bet goes on the card.
    const red = await press(BOB, card, 'Red')
    expect(red.answers).toEqual(['showModal'])
    expect(red.modal.custom_id).toBe(`rlm:${spin}:red`)
    expect(red.modal.components[0].component.value).toBe('10')
    const sent = channel.submit(red, { bet: '30' })
    await bot.onInteraction(sent.interaction)
    expect(sent.answers).toEqual(['deferUpdate'])
    expect(card.text).toContain('**Bob** 30 on Red')

    // Other bet takes anything .rl takes.
    const any = await press(CAROL, card, 'Other bet')
    expect(any.modal.custom_id).toBe(`rlm:${spin}:any`)
    const typed = channel.submit(any, { bet: '25 1st12, 25 0' })
    await bot.onInteraction(typed.interaction)
    expect(card.text).toContain('**Carol** 25 on 1st 12 · 25 on 0')
    const wrong = channel.submit(any, { bet: '25 nowhere' })
    await bot.onInteraction(wrong.interaction)
    expect(wrong.answers).toEqual(['reply (only them)'])

    // At the close the casino draws, and the card shows the ball, then everyone's result.
    expect(timers.waiting).toBe(1)
    await testDb.query(
      `update shared_rounds set closes_at = now() - interval '1 second' where id = $1`,
      [spin],
    )
    timers.runAll()
    await vi.waitFor(() => expect(card.text).toContain('paid back'))
    expect(card.text).toMatch(/^### 🎡 Roulette · Round \d+\n## (🔴|⚫|🟢) \d+ (Red|Black|Green)\n/)
    for (const name of ['Tyton', 'Alice', 'Bob', 'Carol']) {
      expect(card.text).toMatch(new RegExp(`\\*\\*${name}\\*\\* (\\+|−)?[\\d,]+`))
    }
    expect(card.text).toMatch(/-# 180 bet · [\d,]+ paid back$/)
    expect(card.buttons).toEqual([])
    // The rolling ball came first.
    expect(JSON.stringify(card.versions.at(-2))).toContain('No more bets. The ball is rolling…')
  })

  it('moves the card down under the next bet once the channel has buried it', async () => {
    const card = await say(DAVE, '.rl 25 black')
    for (let n = 0; n < 5; n++) await bot.onMessage(channel.type(ERIN, `chat ${n}`))
    const moved = await say(ERIN, '.rl 25 red')
    expect(moved).not.toBe(card)
    expect(card.deleted).toBe(true)
    expect(moved.text).toContain('**Dave** 25 on Black\n**Erin** 25 on Red')
    // The next bet updates the card where it now is.
    await say(DAVE, '.rl 25 even')
    expect(channel.visible.filter((p) => p.text.includes('Roulette ·'))).toEqual([moved])
  })

  it('moves the card down at most once in a while, so a rush of bets does not keep it jumping', async () => {
    // A round of its own: the last test's is closed.
    await testDb.query(
      `update shared_rounds set closes_at = now() - interval '1 second' where settled_at is null`,
    )
    const slow = makeBot({ repostEveryMs: 60_000 })
    await slow.onMessage(channel.type(DAVE, '.rl 25 black'))
    const card = channel.last
    for (let n = 0; n < 5; n++) await slow.onMessage(channel.type(ERIN, `chat ${n}`))
    // Buried, but it went up a moment ago: the bet goes on the card where it is.
    await slow.onMessage(channel.type(ERIN, '.rl 25 red'))
    expect(card.deleted).toBe(false)
    expect(channel.visible.filter((p) => p.text.includes('Roulette ·'))).toEqual([card])
    expect(card.text).toContain('**Dave** 25 on Black\n**Erin** 25 on Red')
  })

  it('folds a rush of bets into one edit of the card', async () => {
    await testDb.query(
      `update shared_rounds set closes_at = now() - interval '1 second' where settled_at is null`,
    )
    const card = await say(TYTON, '.rl 25 red')
    // Discord holds the next edit a while, as when the channel's edit limit is reached.
    const edit = card.edit.bind(card)
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => (release = resolve))
    let edits = 0
    card.edit = async (options: unknown) => {
      edits += 1
      await held
      return edit(options)
    }
    const first = bot.onMessage(channel.type(ALICE, '.rl 25 black'))
    await vi.waitFor(() => expect(edits).toBe(1))
    const bets = () => answered.filter((call) => call.endsWith('/roulette/bet')).length
    const before = bets()
    const rush = [BOB, CAROL, DAVE].map((who) => bot.onMessage(channel.type(who, '.rl 25 odd')))
    // Every bet of the rush is in, and the bot has its answers, while the first edit still waits.
    await vi.waitFor(() => expect(bets()).toBe(before + 3))
    await sleep(50)
    release()
    await Promise.all([first, ...rush])
    // The held edit, then one more with every bet that came in while it waited
    // (the rush's bets reach the casino in any order).
    expect(edits).toBe(2)
    const lines = card.text.split('\n')
    for (const line of [
      '**Tyton** 25 on Red',
      '**Alice** 25 on Black',
      '**Bob** 25 on Odd',
      '**Carol** 25 on Odd',
      '**Dave** 25 on Odd',
    ]) {
      expect(lines).toContain(line)
    }
    expect(card.text).toContain('-# 125 on the table · 5 players')
  })

  it('picks its card back up after a restart, and turns off one whose round was drawn', async () => {
    await testDb.query(
      `update shared_rounds set closes_at = now() - interval '1 second' where settled_at is null`,
    )
    const card = await say(GINA, '.rl 40 red')
    const spin = spinOf(card)

    // The bot restarts while the round is open: the new one has never seen the card.
    timers = new Timers()
    const restarted = makeBot()
    const red = await press(DAVE, card, 'Red', restarted)
    expect(red.modal.custom_id).toBe(`rlm:${spin}:red`)
    const sent = channel.submit(red, { bet: '30' })
    await restarted.onInteraction(sent.interaction)
    expect(card.text).toContain('**Gina** 40 on Red\n**Dave** 30 on Red')
    expect(channel.visible.filter((p) => p.text.includes('Roulette ·'))).toEqual([card])
    // It keeps the round's clock again.
    expect(timers.waiting).toBe(1)

    // The round is drawn while the bot is down again; a bet from its card opens the next round.
    await testDb.query(
      `update shared_rounds set closes_at = now() - interval '1 second' where id = $1`,
      [spin],
    )
    timers = new Timers()
    const again = makeBot()
    const black = await press(ERIN, card, 'Black', again)
    await again.onInteraction(channel.submit(black, { bet: '25' }).interaction)
    expect(card.buttons).toEqual([])
    const next = channel.visible.filter((p) => p.text.includes('Roulette ·')).at(-1)!
    expect(next).not.toBe(card)
    expect(spinOf(next)).not.toBe(spin)
    expect(next.text).toContain('**Erin** 25 on Black')
    expect(next.replyTo).toBe(card.id)
  })

  it('explains a bet it cannot read', async () => {
    expect((await say(FRANK, '.rl')).text).toBe(
      'Type a bet and a place after .rl, like .rl 50 red.',
    )
    expect((await say(FRANK, '.roulette 50')).text).toBe(
      'Say where it goes, like .roulette 50 red.',
    )
  })
})

// ---------------------------------------------------------------- help and hints

describe('help and hints', () => {
  it('shows every command, and lets it go after a while', async () => {
    const help = await say(TYTON, '.help')
    expect(help.text).toContain('### 🎰 Anzul Casino')
    for (const command of [
      '`.bj 100`',
      '`.roulette 50 red`',
      '`.flip 50 heads`',
      '`.slut`',
      '`.rob @player`',
      '`.lb`',
    ]) {
      expect(help.text).toContain(command)
    }
    expect(calls).toEqual([])
    await sleep(HINT_MS * 4)
    expect(help.deleted).toBe(true)
  })

  it('says a game is coming, and where the admin panel is', async () => {
    expect((await say(TYTON, '.crash 50')).text).toBe(
      'Crash is not open yet. Type .help to see what plays here.',
    )
    expect((await say(TYTON, '.admin')).text).toBe(
      'The admin panel is on the site: https://casino.test/admin. The bot never changes the casino’s settings.',
    )
    expect(calls).toEqual([])
  })
})

// ---------------------------------------------------------------- news and drops

describe('the casino’s news in the channel', () => {
  it('posts a drop with a Grab button for everyone, and news from the site after commands', async () => {
    const news = makeBot({ newsEveryMs: 0 })
    await testDb.query(`delete from chat_messages where kind = 'system'`)
    // A drop is waiting, and its time has come.
    await casino.call('GET', '/api/discord/news', {
      member: { id: TYTON.id, username: 'tyton', displayName: 'Tyton' },
    })
    await testDb.query(
      `update economy_drops set appears_at = now() - interval '1 second'
       where season_id = $1 and posted_at is null`,
      [seasonId],
    )
    forgetMoments()

    await say(TYTON, '.bal', news)
    await vi.waitFor(() => expect(channel.last.text).toMatch(/^### 💰 Chat drop!/))
    const drop = channel.last
    expect(drop.replyTo).toBeNull()
    expect(drop.text).toBe(
      '### 💰 Chat drop!\n**100** for the first 3 to grab it: **33** each.\n-# 3 shares left · on the site too, and it closes when the next drop lands',
    )
    expect(drop.buttons.map((b) => b.label)).toEqual(['Grab 33'])

    const before = (await walletOf(TYTON)).balance
    const grab = await press(TYTON, drop, 'Grab', news)
    expect(grab.answers).toEqual(['update'])
    expect(drop.text).toContain('💰 **Tyton** grabbed a share.')
    expect(drop.text).toContain('-# 2 shares left')
    expect((await walletOf(TYTON)).balance).toBe(before + 33)

    const twice = await press(TYTON, drop, 'Grab', news)
    expect(twice.answers).toEqual(['reply (only them)'])
    expect(channel.whispersTo(TYTON).at(-1)?.text).toBe('You already grabbed a share of this drop.')

    const grabId = drop.button('Grab').custom_id as string
    await press(ALICE, drop, 'Grab', news)
    await press(BOB, drop, 'Grab', news)
    expect(drop.text).toContain('💰 **Tyton**, **Alice** and **Bob** grabbed shares.')
    expect(drop.text).toContain('-# Every share is gone')
    expect(drop.buttons).toEqual([])

    const late = channel.click(CAROL, drop, { custom_id: grabId })
    await news.onInteraction(late.interaction)
    expect(channel.whispersTo(CAROL).at(-1)?.text).toMatch(/^Too slow!/)

    // News from the site comes after the next command, once, in one message.
    const site = await createPlayer(testDb, 'sitey')
    await fundWallet(seasonId, site, 0n)
    await testDb.query(
      `insert into chat_messages (kind, body, meta) values
         ('system', 'sitey won 900 on blackjack, 2.5x the bet', $1::jsonb),
         ('system', '⭐ Alice ranked up to Bronze: 40 a day in income.', $2::jsonb)`,
      [
        JSON.stringify({
          tone: 'win',
          userId: site,
          roundId: 9,
          game: 'blackjack',
          category: 'game',
          onCard: true,
        }),
        JSON.stringify({ tone: 'info', userId: await playerId(ALICE) }),
      ],
    )
    await say(BOB, '.bal', news)
    const told = () => channel.visible.filter((p) => p.text.includes('ranked up'))
    await vi.waitFor(() => expect(told()).toHaveLength(1))
    const [message] = told()
    expect(message!.replyTo).toBeNull()
    expect(message!.text).toBe(
      '🎉 sitey won 900 on blackjack, 2.5x the bet.\n-# On the site\n⭐ Alice ranked up to Bronze: 40 a day in income.',
    )
    expect(message!.shown.components?.map((c) => c.accent_color)).toEqual([0xf5c542, 0x4f8dff])

    await say(BOB, '.bal', news)
    await sleep(30)
    expect(told()).toHaveLength(1)
  })

  it('lets two members grab a drop at the same moment, and counts both', async () => {
    const news = makeBot({ newsEveryMs: 0 })
    // The next drop is set to land, and its time has come.
    forgetMoments()
    await casino.call('GET', '/api/discord/news', {
      member: { id: GINA.id, username: 'gina', displayName: 'Gina' },
    })
    await testDb.query(
      `update economy_drops set appears_at = now() - interval '1 second'
       where season_id = $1 and posted_at is null`,
      [seasonId],
    )
    forgetMoments()
    await say(GINA, '.bal', news)
    await vi.waitFor(() => expect(channel.last.text).toMatch(/^### 💰 Chat drop!/))
    const drop = channel.last
    const grabs = [GINA, FRANK].map((who) => channel.click(who, drop, drop.button('Grab')))
    await Promise.all(grabs.map((grab) => news.onInteraction(grab.interaction)))
    for (const grab of grabs) expect(grab.answers).toEqual(['update'])
    expect(drop.text).toMatch(/💰 \*\*(Gina|Frank)\*\* and \*\*(Gina|Frank)\*\* grabbed shares\./)
    expect(drop.text).toContain('-# 1 share left')
  })

  it('asks at most once a minute, and once more when the minute is up', async () => {
    const news = makeBot({ newsEveryMs: 60_000 })
    await say(CAROL, '.bal', news)
    await vi.waitFor(() => expect(calls).toContain('GET /api/discord/news'))
    await sleep(20)
    calls.length = 0
    await say(CAROL, '.bal', news)
    await say(CAROL, '.bal', news)
    expect(calls.filter((c) => c.endsWith('/news'))).toEqual([])
    expect(timers.waiting).toBe(1)
    timers.runAll()
    await vi.waitFor(() => expect(calls.filter((c) => c.endsWith('/news'))).toHaveLength(1))
  })
})

// ---------------------------------------------------------------- the casino's words

describe('the casino’s own words', () => {
  it('takes an admin’s rename after the next command', async () => {
    const rows = await testDb.query<{ id: string }>(
      `insert into config (key, value, effective_at)
       values ('command_blackjack', '["jack"]'::jsonb, now()), ('hustle_name', '"Hustle"'::jsonb, now())
       returning id`,
    )
    try {
      const fresh = makeBot({ settingsEveryMs: 0 })
      await say(TYTON, '.bal', fresh)
      await vi.waitFor(() => expect(fresh.settings().words.bj).toEqual(['jack']))
      expect(fresh.settings().hustleName).toBe('Hustle')

      const dealt = await say(TYTON, '.jack 25', fresh)
      expect(dealt.text).toMatch(/^### 🃏 Blackjack · Tyton/)
      const old = channel.posts.length
      await fresh.onMessage(channel.type(TYTON, '.bj 25'))
      expect(channel.posts.length).toBe(old)

      const help = await say(TYTON, '.help', fresh)
      expect(help.text).toContain('`.jack 100` Blackjack')
      expect(help.text).toContain('`.slut` Hustle: more chips, or a fine')
    } finally {
      await testDb.query(`delete from config where id = any($1)`, [rows.map((r) => r.id)])
    }
  })
})
