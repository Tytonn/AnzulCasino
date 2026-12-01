/**
 * The Discord function as Netlify ships it (scripts/discord/bundle-function.ts):
 * one file that holds every module it needs, tells Netlify to ship it as it
 * is, and answers the bot like the function it came from, against a real
 * database.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Context } from '@netlify/functions'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { config as sourceConfig } from '../../../netlify/functions/discord-api.ts'
import {
  type Bundle,
  bundleFunction,
  mayStayExternal,
} from '../../../scripts/discord/bundle-function.ts'
import { db } from '../../../server/lib/db.ts'
import { ledgerMismatches } from '../../../server/lib/wallet.ts'
import type { DiscordHello } from '../../../shared/features/discord.ts'
import { useTestDatabase } from '../../helpers/db.ts'
import { createSeason } from '../../helpers/fixtures.ts'
import { botClient } from './bot-client.ts'

type Handler = (req: Request, context: Context) => Promise<Response>

interface Bundled {
  default: Handler
  config: Record<string, unknown>
  closeDb: () => Promise<void>
}

const testDb = await useTestDatabase()

const SECRET = randomBytes(24).toString('hex')
const MEMBER = '431234567890123456'
const savedSecret = process.env.BOT_API_SECRET

let dir: string
let bundle: Bundle
let bundled: Bundled
let seasonId: number

beforeAll(async () => {
  process.env.BOT_API_SECRET = SECRET
  seasonId = await createSeason(testDb, 1000n)
  dir = await mkdtemp(join(tmpdir(), 'discord-bundle-'))
  bundle = await bundleFunction(
    join(dir, 'discord-api.mjs'),
    join(import.meta.dirname, 'bundle-entry.ts'),
  )
  bundled = (await import(/* @vite-ignore */ pathToFileURL(bundle.outfile).href)) as Bundled
})

afterAll(async () => {
  await bundled?.closeDb()
  if (dir) await rm(dir, { recursive: true, force: true })
  if (savedSecret === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = savedSecret
  expect(await ledgerMismatches(db(), seasonId)).toEqual([])
})

describe('the Discord function in one file', () => {
  it('holds every package it uses, and imports only what Node has', () => {
    expect(bundle.modules).toBeGreaterThan(100)
    expect(bundle.externals.filter((path) => !mayStayExternal(path))).toEqual([])
  })

  it('keeps the function’s config, and tells Netlify to ship it as it is', () => {
    expect(bundled.config).toEqual({ ...sourceConfig, nodeBundler: 'none' })
  })

  it('answers the bot’s setup check, and refuses what the function refuses', async () => {
    const hello = await botClient(bundled.default, { secret: SECRET }).get<DiscordHello>(
      '/api/discord/hello',
      null,
    )
    expect(hello.status).toBe(200)
    expect(hello.body.season?.id).toBe(seasonId)

    const forged = await botClient(bundled.default, { secret: 'x'.repeat(48) }).get(
      '/api/discord/hello',
      null,
    )
    expect(forged.status).toBe(401)

    const live = await botClient(bundled.default, {
      secret: SECRET,
      deploy: { context: 'production', id: 'live', published: true },
    }).get('/api/discord/hello', null)
    expect(live.status).toBe(403)
    expect(live.body.error.code).toBe('bot_off')
  })

  it('joins a member and plays a hand of blackjack to the end', async () => {
    const bot = botClient(bundled.default, { secret: SECRET })
    const joined = await bot.post(
      '/api/discord/join',
      { username: 'bundle', displayName: 'Bundle' },
      MEMBER,
    )
    expect(joined.status).toBe(200)

    const dealt = await bot.post('/api/discord/blackjack/deal', { bet: '25' }, MEMBER, {
      'idempotency-key': randomUUID(),
    })
    expect(dealt.status).toBe(200)
    expect(dealt.body.round.userId).toBe(joined.body.user.id)

    let round = dealt.body.round
    while (round.status === 'open') {
      const moved = await bot.post(
        '/api/discord/blackjack/move',
        { move: 'stand', roundId: round.id, steps: round.steps },
        MEMBER,
        { 'idempotency-key': randomUUID() },
      )
      expect(moved.status).toBe(200)
      round = moved.body.round
    }
    await bot.settle()
  })
})
