/**
 * The Discord bot's way into the API (server/lib/bot.ts) and its own
 * endpoints (server/features/discord/api.ts), against a real database: a
 * member's player is made on first use, signed requests play like a
 * signed-in player, anything that does not check out is refused, the live
 * site refuses them all, and the timing log sums up the test night.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { coreApi } from '../../../server/core/api.ts'
import { adminApi } from '../../../server/features/admin/api.ts'
import { botPlayRoutes, discordApi } from '../../../server/features/discord/api.ts'
import { NO_PASSWORD } from '../../../server/features/discord/players.ts'
import { economyApi } from '../../../server/features/economy/api.ts'
import { blackjackApi } from '../../../server/games/blackjack/api.ts'
import { db } from '../../../server/lib/db.ts'
import type { DeployInfo } from '../../../server/lib/deploy.ts'
import { ledgerMismatches } from '../../../server/lib/wallet.ts'
import { forgetMoments } from '../../../server/features/season/moments.ts'
import {
  type DiscordBalance,
  type DiscordHello,
  type DiscordJoined,
  type DiscordNews,
  type DiscordPlayers,
  type DiscordShop,
  NEWS_MOST,
  type TimingSample,
  type TimingSummary,
} from '../../../shared/features/discord.ts'
import { apiClient } from '../../helpers/api.ts'
import { useTestDatabase } from '../../helpers/db.ts'
import { createPlayer, createSeason, fundWallet, loggedIn } from '../../helpers/fixtures.ts'
import { botClient, PREVIEW } from './bot-client.ts'

const testDb = await useTestDatabase()

const SECRET = randomBytes(24).toString('hex')
const MEMBER = '412345678901234567'
const OTHER = '498765432109876543'
const START = 1000n

let seasonId: number
const savedSecret = process.env.BOT_API_SECRET

beforeAll(async () => {
  process.env.BOT_API_SECRET = SECRET
  seasonId = await createSeason(testDb, START)
})

beforeEach(async () => {
  process.env.BOT_API_SECRET = SECRET
  await testDb.query(`delete from rate_limits`)
})

afterAll(async () => {
  if (savedSecret === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = savedSecret
  expect(await ledgerMismatches(db(), seasonId)).toEqual([])
})

const key = () => ({ 'idempotency-key': randomUUID() })

const PRODUCTION: DeployInfo = { context: 'production', id: 'live', published: true }

async function join(discordId: string, displayName = 'Tyton', username = 'tyton') {
  const res = await botClient(discordApi, { secret: SECRET }).post<DiscordJoined>(
    '/api/discord/join',
    { username, displayName },
    discordId,
  )
  expect(res.status).toBe(200)
  return res.body
}

describe('players for Discord members', () => {
  it('asks a member without a player to join, and joining makes one with the starting balance', async () => {
    const bot = botClient(discordApi, { secret: SECRET })
    const before = await bot.get('/api/discord/balance', MEMBER)
    expect(before.status).toBe(401)
    expect(before.body.error.code).toBe('not_linked')

    const joined = await join(MEMBER, 'Tyton 🎲', 'tyton')
    expect(joined.created).toBe(true)
    expect(joined.user.displayName).toBe('Tyton 🎲')
    expect(joined.user.username).toBe('tyton')
    expect(joined.wallet).toEqual({ balance: Number(START), vault: 0 })

    const [row] = await testDb.query<{ password_hash: string; discord_id: string }>(
      `select password_hash, discord_id from users where id = $1`,
      [joined.user.id],
    )
    expect(row).toEqual({ password_hash: NO_PASSWORD, discord_id: MEMBER })

    // No password signs in to a Discord player, not even the stored text.
    const login = await apiClient(coreApi, { deploy: PREVIEW }).post('/api/auth/login', {
      username: 'tyton',
      password: NO_PASSWORD,
    })
    expect(login.body.error.code).toBe('bad_credentials')
  })

  it('finds the same player again, renames it to match Discord, and pays the start once', async () => {
    const first = await join(OTHER, 'Bob', 'bob.the.builder')
    const again = await join(OTHER, 'Robert', 'bob.the.builder')
    expect(again.created).toBe(false)
    expect(again.user.id).toBe(first.user.id)
    expect(again.user.displayName).toBe('Robert')
    expect(first.user.username).toBe('bob_the_builder')

    const starts = await testDb.query<{ count: number }>(
      `select count(*)::int as count from ledger where user_id = $1 and reason = 'season_start'`,
      [first.user.id],
    )
    expect(starts[0]?.count).toBe(1)
  })

  it('gives a member whose username is taken another one', async () => {
    await createPlayer(testDb, 'carol')
    const joined = await join('423456789012345678', 'Carol', 'carol')
    expect(joined.user.username).toMatch(/^carol_\d{4}$/)
  })
})

describe('signed requests as the player', () => {
  it('play blackjack like a signed-in player, with the time in the function', async () => {
    const { user } = await join(MEMBER)
    const bot = botClient(blackjackApi, { secret: SECRET })
    const headers = key()
    const dealt = await bot.post('/api/blackjack/deal', { bet: '25' }, MEMBER, headers)
    expect(dealt.status).toBe(200)
    expect(dealt.body.round.userId).toBe(user.id)
    expect(dealt.headers.get('server-timing')).toMatch(/^app;dur=\d+$/)

    // The same key gives the first answer and deals nothing new.
    const replay = await bot.post('/api/blackjack/deal', { bet: '25' }, MEMBER, headers)
    expect(replay.body.round.id).toBe(dealt.body.round.id)

    // Finish the hand, whatever it is, so the next test starts clean.
    let round = dealt.body.round
    while (round.status === 'open') {
      const moved = await bot.post(
        '/api/blackjack/move',
        { move: 'stand', roundId: round.id, steps: round.steps },
        MEMBER,
        key(),
      )
      expect(moved.status).toBe(200)
      round = moved.body.round
    }

    const me = await botClient(coreApi, { secret: SECRET }).get('/api/me', MEMBER)
    expect(me.body.user.id).toBe(user.id)
  })

  it('work, then hit the cooldown', async () => {
    await join(MEMBER)
    const bot = botClient(economyApi, { secret: SECRET })
    const worked = await bot.post('/api/economy/work', {}, MEMBER, key())
    expect(worked.status).toBe(200)
    expect(worked.body.result.outcome).toBe('paid')
    const again = await bot.post('/api/economy/work', {}, MEMBER, key())
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('cooldown')
    expect(typeof again.body.error.readyAt).toBe('string')
  })

  it('show the balance with the vault, rank and place', async () => {
    const { user } = await join(MEMBER)
    const res = await botClient(discordApi, { secret: SECRET }).get<DiscordBalance>(
      '/api/discord/balance',
      MEMBER,
    )
    expect(res.status).toBe(200)
    const [wallet] = await testDb.query<{ balance: string; vault: string }>(
      `select balance, vault from wallets where season_id = $1 and user_id = $2`,
      [seasonId, user.id],
    )
    expect(res.body.balance).toBe(Number(wallet?.balance))
    expect(res.body.vault).toBe(Number(wallet?.vault))
    expect(res.body.tier).toBe('base')
    expect(res.body.place).toBeGreaterThanOrEqual(1)
    expect(res.body.players).toBeGreaterThanOrEqual(res.body.place)
    expect(res.body.season.over).toBe(false)
  })

  it('count against the player’s rate limit', async () => {
    await join(MEMBER)
    const bot = botClient(discordApi, { secret: SECRET })
    // The limit counts in fixed one-minute windows: start in a fresh one, so all 121 land in it.
    const left = 60_000 - (Date.now() % 60_000)
    if (left < 5_000) await sleep(left + 50)
    const answers = []
    for (let i = 0; i < 121; i++)
      answers.push((await bot.get('/api/discord/balance', MEMBER)).status)
    expect(answers.slice(0, 120).every((s) => s === 200)).toBe(true)
    expect(answers[120]).toBe(429)
  })
})

describe('the bot’s plays, through the Discord function', () => {
  it('deals, moves, reads the room and works under /api/discord/, by the games’ own rules', async () => {
    const { user } = await join(MEMBER)
    const bot = botClient(discordApi, { secret: SECRET })
    const dealt = await bot.post('/api/discord/blackjack/deal', { bet: '25' }, MEMBER, key())
    expect(dealt.status).toBe(200)
    expect(dealt.body.round.userId).toBe(user.id)
    expect(dealt.headers.get('server-timing')).toMatch(/^app;dur=\d+$/)
    let round = dealt.body.round
    while (round.status === 'open') {
      const moved = await bot.post(
        '/api/discord/blackjack/move',
        { move: 'stand', roundId: round.id, steps: round.steps },
        MEMBER,
        key(),
      )
      expect(moved.status).toBe(200)
      round = moved.body.round
    }
    const room = await bot.get('/api/discord/blackjack/room', MEMBER)
    expect(room.status).toBe(200)
    expect(room.body.rounds.some((r: { id: number }) => r.id === round.id)).toBe(true)

    // The same rules: a chip-moving request needs its key, and a bet its schema.
    const keyless = await bot.post('/api/discord/blackjack/deal', { bet: '25' }, MEMBER)
    expect(keyless.body.error.code).toBe('missing_idempotency_key')
    const nonsense = await bot.post('/api/discord/blackjack/deal', { bet: 'lots' }, MEMBER, key())
    expect(nonsense.status).toBe(400)

    await join(OTHER, 'Alice', 'alice')
    const worked = await bot.post('/api/discord/economy/work', {}, OTHER, key())
    expect(worked.status).toBe(200)
    expect(worked.body.result.outcome).toBe('paid')
  })

  it('serves only the routes the bot plays', async () => {
    await join(MEMBER)
    const bot = botClient(discordApi, { secret: SECRET })
    expect(botPlayRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'GET /api/discord/blackjack/room',
      'GET /api/discord/economy/state',
      'GET /api/discord/heist/state',
      'POST /api/discord/blackjack/deal',
      'POST /api/discord/blackjack/move',
      'POST /api/discord/coinflip/play',
      'POST /api/discord/economy/collect',
      'POST /api/discord/economy/crime',
      'POST /api/discord/economy/drops/claim',
      'POST /api/discord/economy/hustle',
      'POST /api/discord/economy/tier',
      'POST /api/discord/economy/work',
      'POST /api/discord/heist/extra-attempt',
      'POST /api/discord/heist/shield',
      'POST /api/discord/heist/steal',
      'POST /api/discord/heist/vault',
      'POST /api/discord/roulette/bet',
      'POST /api/discord/roulette/settle',
    ])
    for (const path of [
      '/api/discord/economy/challenges/claim',
      '/api/discord/admin/giveaway',
      '/api/discord/chat',
    ]) {
      expect((await bot.post(path, {}, MEMBER, key())).status, path).toBe(404)
    }
    expect((await bot.get('/api/discord/heist/steals', MEMBER)).status).toBe(404)
  })
})

describe('refused requests', () => {
  const balance = (options: Parameters<typeof botClient>[1], discordId: string | null = MEMBER) =>
    botClient(discordApi, options).get('/api/discord/balance', discordId)

  it('refuses a signature that does not check out', async () => {
    await join(MEMBER)
    expect((await balance({ secret: randomBytes(24).toString('hex') })).status).toBe(401)
    expect((await balance({ secret: SECRET, now: Date.now() - 61_000 })).status).toBe(401)
    expect((await balance({ secret: SECRET, now: Date.now() + 61_000 })).status).toBe(401)
    expect((await balance({ secret: SECRET, signPath: '/api/discord/balance?x=1' })).status).toBe(
      401,
    )
    expect((await balance({ secret: SECRET }, 'not-a-member')).status).toBe(401)

    // A body other than the one signed.
    const bot = botClient(blackjackApi, { secret: SECRET, signBody: '{"bet":"25"}' })
    const dealt = await bot.post('/api/blackjack/deal', { bet: '2500' }, MEMBER, key())
    expect(dealt.status).toBe(401)
    expect(dealt.body.error.message).toMatch(/signature/)
  })

  it('refuses every signed request on the live site and on unknown deploys', async () => {
    for (const deploy of [
      PRODUCTION,
      { ...PRODUCTION, published: false },
      { context: 'deploy-preview', id: 'x', published: true },
      null,
    ]) {
      const res = await balance({ secret: SECRET, deploy })
      expect(res.status).toBe(403)
      expect(res.body.error.code).toBe('bot_off')
    }
  })

  it('refuses signed requests while the secret is missing or short', async () => {
    delete process.env.BOT_API_SECRET
    const missing = await balance({ secret: SECRET })
    expect(missing.status).toBe(403)
    expect(missing.body.error.message).toMatch(/BOT_API_SECRET/)
    process.env.BOT_API_SECRET = 'short'
    expect((await balance({ secret: 'short' })).status).toBe(403)
  })

  it('keeps the bot off public and admin routes, and players off the bot’s', async () => {
    await join(MEMBER)
    const login = await botClient(coreApi, { secret: SECRET }).post(
      '/api/auth/login',
      { username: 'tyton', password: 'whatever1' },
      MEMBER,
    )
    expect(login.status).toBe(403)
    const admin = await botClient(adminApi, { secret: SECRET }).get('/api/admin/players', MEMBER)
    expect(admin.status).toBe(403)
    // A player's route needs a member to act for.
    expect((await balance({ secret: SECRET }, null)).status).toBe(401)

    const id = await createPlayer(testDb)
    const player = await loggedIn(discordApi, id, { deploy: PREVIEW })
    expect((await player.get('/api/discord/hello')).status).toBe(403)
    expect(
      (await player.post('/api/discord/join', { username: 'x', displayName: 'x' })).status,
    ).toBe(403)
  })
})

describe('the bot’s own routes', () => {
  it('says hello with the deploy and the season', async () => {
    const res = await botClient(discordApi, { secret: SECRET }).get<DiscordHello>(
      '/api/discord/hello',
      null,
    )
    expect(res.status).toBe(200)
    expect(res.body.deploy).toBe('deploy-preview')
    expect(res.body.season?.id).toBe(seasonId)
    // The casino's settings the bot reads: its command words and the numbers its answers name.
    expect(res.body.settings).toMatchObject({ prefix: '.', hustleName: 'Slut', minBet: 25 })
    expect(res.body.settings.commands.command_blackjack).toEqual(['bj', 'blackjack'])
    expect(res.body.settings.commands.command_hustle).toEqual(['slut'])
  })

  it('says hello with the casino’s words after an admin renames a command', async () => {
    const rows = await testDb.query<{ id: string }>(
      `insert into config (key, value, effective_at)
       values ('command_blackjack', '["jack"]'::jsonb, now()), ('command_prefix', '"!"'::jsonb, now())
       returning id`,
    )
    try {
      const res = await botClient(discordApi, { secret: SECRET }).get<DiscordHello>(
        '/api/discord/hello',
        null,
      )
      expect(res.body.settings.prefix).toBe('!')
      expect(res.body.settings.commands.command_blackjack).toEqual(['jack'])
    } finally {
      await testDb.query(`delete from config where id = any($1)`, [rows.map((r) => r.id)])
    }
  })

  it('saves the timing log and sums it up on previews only', async () => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const sample = (over: Partial<TimingSample>): TimingSample => ({
      at: at(1),
      kind: 'command',
      name: 'bj',
      outcome: 'ok',
      totalMs: 700,
      gatewayMs: 40,
      apiMs: 420,
      serverMs: 180,
      apiCalls: 1,
      deferred: false,
      idleSeconds: 12,
      revealMs: null,
      ...over,
    })
    const samples = [
      sample({ at: at(30), totalMs: 2600, apiMs: 2300, serverMs: 1900, idleSeconds: 900 }),
      sample({ totalMs: 600 }),
      sample({ kind: 'button', name: 'hit', totalMs: 450 }),
      sample({ name: 'work', outcome: 'cooldown', totalMs: 500 }),
    ]
    const bot = botClient(discordApi, { secret: SECRET })
    const saved = await bot.post('/api/discord/timings', { samples }, null)
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ saved: 4 })
    const bad = await bot.post(
      '/api/discord/timings',
      { samples: [{ ...samples[0], totalMs: -1 }] },
      null,
    )
    expect(bad.status).toBe(400)

    const id = await createPlayer(testDb)
    await fundWallet(seasonId, id, 0n)
    const player = await loggedIn(discordApi, id, { deploy: PREVIEW })
    const summary = await player.get<TimingSummary>('/api/discord/timings')
    expect(summary.status).toBe(200)
    expect(summary.body.all).toEqual({ count: 4, p50: 500, p90: 2600, max: 2600 })
    expect(summary.body.warm.count).toBe(3)
    expect(summary.body.cold).toHaveLength(1)
    expect(summary.body.cold[0]?.totalMs).toBe(2600)
    expect(summary.body.slowest[0]?.totalMs).toBe(2600)
    expect(summary.body.outcomes).toEqual({ cooldown: 1 })
    const bj = summary.body.byName.find((row) => row.name === 'bj')
    expect(bj).toMatchObject({ kind: 'command', count: 2, max: 2600 })

    const since = await player.get<TimingSummary>(
      `/api/discord/timings?since=${encodeURIComponent(at(10))}`,
    )
    expect(since.body.all.count).toBe(3)

    const live = await loggedIn(discordApi, id, { deploy: PRODUCTION })
    expect((await live.get('/api/discord/timings')).status).toBe(404)
  })
})

describe('the leaderboard, the shop and the news', () => {
  const bot = () => botClient(discordApi, { secret: SECRET })
  const THIRD = '433333333333333333'
  const userOf = async (discordId: string) => {
    const [row] = await testDb.query<{ id: string }>(`select id from users where discord_id = $1`, [
      discordId,
    ])
    if (!row) throw new Error(`No player for ${discordId}`)
    return row.id
  }

  /** A system post, as a lane writes one, made `minutesAgo` minutes ago. */
  async function post(body: string, meta: Record<string, unknown>, minutesAgo = 0) {
    const [row] = await testDb.query<{ id: string }>(
      `insert into chat_messages (kind, body, meta, created_at)
       values ('system', $1, $2::jsonb, now() - make_interval(mins => $3)) returning id`,
      [body, JSON.stringify(meta), minutesAgo],
    )
    return Number(row!.id)
  }

  /** Lands a chat drop on the next request that moves the season on. */
  async function dropDue() {
    // The first request schedules one; then its time comes.
    await bot().get('/api/discord/news', MEMBER)
    await testDb.query(
      `update economy_drops set appears_at = now() - interval '1 second'
       where season_id = $1 and posted_at is null`,
      [seasonId],
    )
    forgetMoments()
  }

  it('lists the season’s players best first, with who plays through Discord', async () => {
    await join(MEMBER)
    await join(OTHER, 'Alice', 'alice')
    const site = await createPlayer(testDb, 'sitey')
    await fundWallet(seasonId, site, 5000n)

    const res = await bot().get<DiscordPlayers>('/api/discord/players', MEMBER)
    expect(res.status).toBe(200)
    expect(res.body.me).toBe(await userOf(MEMBER))
    expect(res.body.season).toMatchObject({ id: seasonId, name: 'Test season', over: false })
    const [first] = res.body.players
    expect(first).toMatchObject({ username: 'sitey', discordId: null, place: 1, netWorth: 5000 })
    const alice = res.body.players.find((p) => p.discordId === OTHER)
    expect(alice).toMatchObject({ displayName: 'Alice', tier: 'base' })
    expect(alice!.netWorth).toBe(alice!.balance + alice!.vault)
    expect(res.body.players.map((p) => p.place)).toEqual(res.body.players.map((_, i) => i + 1))
  })

  it('opens the shop in one answer: the wallet, the ranks and the shields', async () => {
    await join(MEMBER)
    const res = await bot().get<DiscordShop>('/api/discord/shop', MEMBER)
    expect(res.status).toBe(200)
    const [wallet] = await testDb.query<{ balance: string }>(
      `select balance from wallets where season_id = $1 and user_id = $2`,
      [seasonId, await userOf(MEMBER)],
    )
    expect(res.body.balance).toBe(Number(wallet!.balance))
    expect(res.body.economy?.ranks.next?.tier).toBe('bronze')
    expect(res.body.heist).toMatchObject({ phase: 'open', me: { charges: 0, extraBought: false } })

    const stranger = await bot().get('/api/discord/shop', '455555555555555555')
    expect(stranger.status).toBe(401)
    expect(stranger.body.error.code).toBe('not_linked')
  })

  it('brings only a drop that can still be grabbed when the bot has just started', async () => {
    await join(MEMBER)
    await testDb.query(`delete from chat_messages where kind = 'system'`)
    const site = await createPlayer(testDb)
    await post('alice won 500 on blackjack, 2x the bet', {
      tone: 'win',
      userId: site,
      roundId: 1,
      game: 'blackjack',
      category: 'game',
      onCard: true,
    })
    await dropDue()

    const first = await bot().get<DiscordNews>('/api/discord/news', MEMBER)
    expect(first.status).toBe(200)
    expect(first.body.items).toHaveLength(1)
    const [drop] = first.body.items
    expect(drop).toMatchObject({ kind: 'drop', tone: 'win' })
    expect(drop!.body).toMatch(/^💰 Chat drop!/)
    expect(drop!.drop).toMatchObject({ pot: 100, winners: 3, share: 33, open: true, grabbed: [] })
    expect(first.body.latest).toBeGreaterThanOrEqual(drop!.id)

    // Asked again after it, nothing is new.
    const again = await bot().get<DiscordNews>(
      `/api/discord/news?after=${first.body.latest}`,
      MEMBER,
    )
    expect(again.body).toEqual({ latest: first.body.latest, items: [] })

    // A drop shows who grabbed it, and goes once every share is gone.
    await join(OTHER, 'Alice', 'alice')
    await join(THIRD, 'Bob', 'bob')
    const grab = (discordId: string) =>
      bot().post('/api/discord/economy/drops/claim', { dropId: drop!.drop!.id }, discordId, key())
    expect((await grab(OTHER)).status).toBe(200)
    const grabbed = await bot().get<DiscordNews>('/api/discord/news', MEMBER)
    expect(grabbed.body.items[0]?.drop?.grabbed).toEqual([
      { userId: await userOf(OTHER), displayName: 'Alice', amount: 33 },
    ])
    expect((await grab(THIRD)).status).toBe(200)
    expect((await grab(MEMBER)).status).toBe(200)
    const gone = await bot().get<DiscordNews>('/api/discord/news', MEMBER)
    expect(gone.body.items).toEqual([])
  })

  it('brings the news the channel has not seen, and never what the bot answered itself', async () => {
    await join(MEMBER)
    const me = await userOf(MEMBER)
    const site = await createPlayer(testDb)
    const start = await bot().get<DiscordNews>('/api/discord/news', MEMBER)
    const after = start.body.latest

    // What the bot showed in the channel already, or is not news.
    await post('tyton robbed alice for 50 chips.', { tone: 'win', userId: me, category: 'game' })
    await post('tyton won 400 on roulette', {
      tone: 'win',
      userId: me,
      roundId: 7,
      game: 'roulette',
      category: 'game',
    })
    await post('tyton has 900 chips', {
      tone: 'info',
      userId: site,
      category: 'game',
      lookup: { kind: 'balance' },
    })
    await post('sitey parked cars. +4', {
      tone: 'win',
      userId: site,
      category: 'game',
      income: { command: 'work', outcome: 'paid', amount: 4, line: 'x', big: false },
    })
    await post('Too old to tell.', { tone: 'info' }, 20)
    const deleted = await post('Taken down.', { tone: 'info' })
    await testDb.query(`update chat_messages set deleted_at = now() where id = $1`, [deleted])

    // News.
    const steal = await post('sitey robbed tyton for 120 chips.', {
      tone: 'win',
      userId: site,
      category: 'game',
    })
    const big = await post('sitey won 900 on blackjack, 2.5x the bet', {
      tone: 'win',
      userId: site,
      roundId: 9,
      game: 'blackjack',
      category: 'game',
      onCard: true,
    })
    const crime = await post('sitey robbed a bank. +2,000', {
      tone: 'win',
      userId: site,
      category: 'game',
      income: { command: 'crime', outcome: 'paid', amount: 2000, line: 'x', big: true },
    })
    const rank = await post('⭐ Tyton ranked up to Bronze: 40 a day in income.', {
      tone: 'info',
      userId: me,
    })

    const res = await bot().get<DiscordNews>(`/api/discord/news?after=${after}`, MEMBER)
    expect(res.status).toBe(200)
    expect(res.body.items.map((item) => [item.id, item.kind, item.tone])).toEqual([
      [steal, 'steal', 'win'],
      [big, 'round', 'win'],
      [crime, 'income', 'win'],
      [rank, 'news', 'info'],
    ])
    expect(res.body.items[3]?.body).toBe('⭐ Tyton ranked up to Bronze: 40 a day in income.')
    expect(res.body.latest).toBe(rank)
  })

  it(`brings at most the newest ${NEWS_MOST} at a time`, async () => {
    await join(MEMBER)
    const start = await bot().get<DiscordNews>('/api/discord/news', MEMBER)
    const ids: number[] = []
    for (let n = 1; n <= NEWS_MOST + 2; n++) ids.push(await post(`News ${n}`, { tone: 'info' }))
    const res = await bot().get<DiscordNews>(`/api/discord/news?after=${start.body.latest}`, MEMBER)
    expect(res.body.items.map((item) => item.id)).toEqual(ids.slice(-NEWS_MOST))
    expect(res.body.latest).toBe(ids.at(-1))
  })
})
