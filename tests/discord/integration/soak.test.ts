/**
 * Ten members at once, for a while: Tyton's casino has about ten players,
 * and here all ten play every game and command the bot has at the same
 * time, wave after wave, through the stand-in Discord against the real API
 * and database. Steals go both ways between the same two players at the
 * same moment, everyone bets on one roulette round, and the shop, the vault
 * and income run alongside.
 *
 * Afterwards: every wallet still equals the sum of its ledger, no wallet or
 * vault went below zero, every typed command and every click was answered,
 * none came back as the casino failing or not answering, each roulette
 * round kept one card, each member was welcomed once, and the timing log
 * has a sample for everything.
 *
 * SOAK_WAVES sets how many waves run: 3 by default, so the suite stays
 * quick. A longer soak, which also prints how long each command took:
 *
 *   SOAK_WAVES=40 npx vitest run tests/discord/integration/soak.test.ts --silent=false
 */
import { randomBytes } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { BotConfig } from '../../../bot/config.ts'
import { textEmojis } from '../../../bot/emojis.ts'
import { createHandlers } from '../../../bot/handlers.ts'
import { TimingLog } from '../../../bot/timing.ts'
import { db } from '../../../server/lib/db.ts'
import { ledgerMismatches } from '../../../server/lib/wallet.ts'
import type { TimingSample } from '../../../shared/features/discord.ts'
import { useTestDatabase } from '../../helpers/db.ts'
import { createSeason } from '../../helpers/fixtures.ts'
import { fakeCasino, person, Timers } from './bot-harness.ts'
import { Channel, type FakeClick, type Person, type Posted } from './fake-discord.ts'

const testDb = await useTestDatabase()

const SECRET = randomBytes(24).toString('hex')
const CHANNEL = '1100000000000000001'
const ROLE = '1200000000000000002'
const WAVES = Number(process.env.SOAK_WAVES ?? 3)
const PLAYERS: Person[] = Array.from({ length: 10 }, (_, i) =>
  person(`49000000000000000${i}`, `Player${i + 1}`, [ROLE]),
)

const { casino, pending, calls } = fakeCasino(SECRET)
const samples: TimingSample[] = []
const timings = new TimingLog(async (batch) => {
  await casino.call('POST', '/api/discord/timings', { member: null, body: { samples: batch } })
  samples.push(...batch)
}, 60_000)
const config: BotConfig = {
  token: 'not-used-here',
  secret: SECRET,
  casinoUrl: 'https://casino.test',
  channelId: CHANNEL,
  roleId: ROLE,
}
const timers = new Timers()
const channel = new Channel(CHANNEL)
const bot = createHandlers({
  config,
  casino,
  emojis: textEmojis,
  timings,
  minBet: 10,
  hintMs: 60_000,
  pause: async () => undefined,
  later: timers.later,
  // News and the settings ride on calls here as in play, at most this often.
  newsEveryMs: 200,
  settingsEveryMs: 500,
})

let seasonId: number
const savedSecret = process.env.BOT_API_SECRET

beforeAll(async () => {
  process.env.BOT_API_SECRET = SECRET
  seasonId = await createSeason(testDb, 1_000_000n)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'error')
})

afterAll(async () => {
  await Promise.all(pending.splice(0))
  if (savedSecret === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = savedSecret
})

// ---------------------------------------------------------------- one member's wave

/** Every command typed, with whether it is answered by a post of its own. */
const typed: { message: string; text: string; answered: boolean }[] = []
const clicks: FakeClick[] = []

/** A member types a command; returns the bot's answer to it, if it posted one. */
async function type(who: Person, text: string): Promise<Posted | null> {
  const message = channel.type(who, text)
  await bot.onMessage(message)
  const answer = channel.posts.find((post) => post.replyTo === message.id) ?? null
  typed.push({ message: message.id, text, answered: answer !== null })
  return answer
}

/** A member presses a button on a post, if it is there and can be pressed. */
async function press(who: Person, post: Posted | null | undefined, label: string) {
  const button = post?.buttons.find(
    (b) => (b.label === label || b.label.startsWith(`${label} `)) && !b.disabled,
  )
  if (!post || !button) return null
  const click = channel.click(who, post, button)
  clicks.push(click)
  await bot.onInteraction(click.interaction)
  return click
}

/** Who each member robs: their partner, who robs them back at the same moment. */
const partner = (index: number) => PLAYERS[index ^ 1]!

async function wave(who: Person, index: number, n: number): Promise<void> {
  // Blackjack: a hand, stood on.
  const hand = await type(who, '.bj 25')
  await press(who, hand, 'Stand')
  // A coin flip, then once more from its buttons.
  const coin = await type(who, `.cf 25 ${index % 2 ? 'heads' : 'tails'}`)
  await press(who, coin, index % 2 ? 'Tails' : 'Heads')
  // Everyone on the same roulette round.
  await type(who, `.rl 25 ${index % 2 ? 'red' : 'black'}, 25 ${index}`)
  // Income, the vault, a steal both ways at once.
  await type(who, '.work')
  await type(who, '.slut')
  await type(who, '.crime')
  await type(who, '.collect')
  await type(who, n % 2 ? '.with 25' : '.dep 25')
  await type(who, `.rob <@${partner(index).id}>`)
  // The standings, a shield from the shop, and the help.
  await type(who, '.bal')
  await type(who, `.bal <@${partner(index).id}>`)
  await type(who, '.lb')
  const door = await type(who, '.shop')
  await press(who, door, 'Open my shop')
  await press(who, channel.whispersTo(who).at(-1), 'Shield')
  await type(who, '.help')
}

/** The open round's card, by the spin its buttons bet on. */
function rouletteCard(): Posted | undefined {
  return channel.posts.findLast((post) => post.buttons.some((b) => b.label === 'Red'))
}

/** Closes the round everyone bet on, and waits for its card to show how it ended. */
async function drawRoulette(): Promise<void> {
  const card = rouletteCard()
  if (!card) throw new Error('No roulette card is up')
  const spin = Number(card.button('Red').custom_id.split(':')[1])
  for (const who of PLAYERS) expect(card.text).toContain(`**${who.displayName}**`)
  await testDb.query(
    `update shared_rounds set closes_at = now() - interval '1 second' where id = $1`,
    [spin],
  )
  timers.runAll()
  await vi.waitFor(() => expect(card.text).toContain('paid back'), { timeout: 10_000 })
}

/** A share of the samples at or under it: p50, p90. */
function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0
}

// ---------------------------------------------------------------- the soak

describe('ten members at once', () => {
  it(
    `plays ${WAVES} waves of every command, all ten at the same time, and keeps every chip`,
    async () => {
      const startedAt = Date.now()
      for (let n = 0; n < WAVES; n++) {
        // The casino's own limit is 120 calls a minute per member; ten friends
        // never come near it, but a soak packs minutes of play into seconds.
        await testDb.query(`delete from rate_limits`)
        await Promise.all(PLAYERS.map((who, index) => wave(who, index, n)))
        await drawRoulette()
      }
      await timings.flush()
      await Promise.all(pending.splice(0))
      const seconds = (Date.now() - startedAt) / 1000

      // Every chip is where the ledger says, and nobody went below zero.
      expect(await ledgerMismatches(db(), seasonId)).toEqual([])
      const [below] = await testDb.query<{ n: number }>(
        `select count(*)::int as n from wallets where season_id = $1 and (balance < 0 or vault < 0)`,
        [seasonId],
      )
      expect(below?.n).toBe(0)

      // Every command and click was answered, and none failed.
      const unanswered = typed.filter((t) => !t.answered && !t.text.startsWith('.rl'))
      expect(unanswered).toEqual([])
      for (const click of clicks) expect(click.answers.length, click.customId).toBeGreaterThan(0)
      expect(console.error).not.toHaveBeenCalled()
      const failed = samples.filter(
        (s) =>
          ['unreachable', 'casino_error', 'rate_limited'].includes(s.outcome) ||
          /^http_5/.test(s.outcome),
      )
      expect(failed).toEqual([])
      expect(
        channel.posts.some((post) => /did not answer|turned the bot away/.test(post.text)),
      ).toBe(false)

      // One card per roulette round in the channel: a card the channel buried went up again
      // under the next bet, and its old copy came down. And one welcome per member.
      const roundOf = (post: Posted) => /^### \S+ Roulette · Round (\d+)/.exec(post.text)?.[1]
      const cards = channel.posts.filter((post) => roundOf(post) !== undefined)
      const shown = cards.filter((post) => !post.deleted).map(roundOf)
      expect(new Set(shown).size).toBe(shown.length)
      expect(shown).toHaveLength(WAVES)
      const welcomes = channel.posts.filter((post) => post.text.startsWith('### 👋 Welcome'))
      expect(welcomes).toHaveLength(PLAYERS.length)

      // A sample for every command and click the casino was asked about.
      expect(samples.length).toBeGreaterThanOrEqual(
        typed.length - typed.filter((t) => t.text === '.help' || t.text === '.shop').length,
      )

      if (WAVES > 3) {
        const byName = new Map<string, TimingSample[]>()
        for (const s of samples) byName.set(s.name, [...(byName.get(s.name) ?? []), s])
        const lines = [...byName].map(([name, all]) => {
          const ms = all.map((s) => s.totalMs)
          const calls = all.reduce((sum, s) => sum + s.apiCalls, 0) / all.length
          return `${name.padEnd(9)} ${String(ms.length).padStart(5)}  p50 ${String(percentile(ms, 0.5)).padStart(4)} ms  p90 ${String(percentile(ms, 0.9)).padStart(4)} ms  slowest ${String(Math.max(...ms)).padStart(5)} ms  ${calls.toFixed(2)} calls`
        })
        const paths = new Map<string, number>()
        for (const call of calls) {
          const path = call.replace('/api/discord/', '').replace(/\/\d+/g, '/:id')
          paths.set(path, (paths.get(path) ?? 0) + 1)
        }
        const outcomes = new Map<string, number>()
        for (const s of samples) outcomes.set(s.outcome, (outcomes.get(s.outcome) ?? 0) + 1)
        console.log(
          [
            `${WAVES} waves, ${typed.length} commands and ${clicks.length} clicks in ${seconds.toFixed(1)} s`,
            `roulette cards put up again under a bet: ${cards.length - WAVES}`,
            ...lines,
            `outcomes: ${[...outcomes].map(([o, n]) => `${o} ${n}`).join(', ')}`,
            `casino calls a wave: ${[...paths].map(([path, n]) => `${path} ${(n / WAVES).toFixed(1)}`).join(', ')}`,
          ].join('\n'),
        )
      }
    },
    5 * 60_000,
  )
})
