/**
 * A Discord member joining a preview with no season running: a test season
 * starts, as when a test account signs in, and two first commands at once
 * make one player.
 */
import { randomBytes } from 'node:crypto'

import { afterAll, beforeAll, expect, it } from 'vitest'

import { discordApi } from '../../../server/features/discord/api.ts'
import { db } from '../../../server/lib/db.ts'
import { ledgerMismatches } from '../../../server/lib/wallet.ts'
import type { DiscordJoined } from '../../../shared/features/discord.ts'
import { useTestDatabase } from '../../helpers/db.ts'
import { botClient } from './bot-client.ts'

const testDb = await useTestDatabase()

const SECRET = randomBytes(24).toString('hex')
const MEMBER = '412345678901234567'
const savedSecret = process.env.BOT_API_SECRET

beforeAll(() => {
  process.env.BOT_API_SECRET = SECRET
})

afterAll(() => {
  if (savedSecret === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = savedSecret
})

it('starts a test season on a preview without one, and makes one player for two joins at once', async () => {
  expect(await testDb.query(`select id from seasons`)).toEqual([])
  const bot = botClient(discordApi, { secret: SECRET })
  const join = () =>
    bot.post<DiscordJoined>('/api/discord/join', { username: 'ty', displayName: 'Ty' }, MEMBER)
  const [a, b] = await Promise.all([join(), join()])
  expect(a.status).toBe(200)
  expect(b.status).toBe(200)
  expect(a.body.user.id).toBe(b.body.user.id)
  expect([a.body.created, b.body.created].sort()).toEqual([false, true])
  // "ty" is too short for a username, so it gets digits.
  expect(a.body.user.username).toMatch(/^ty_\d{4}$/)

  const seasons = await testDb.query<{ id: number; name: string; status: string }>(
    `select id, name, status from seasons`,
  )
  expect(seasons).toHaveLength(1)
  expect(seasons[0]?.name).toBe('Test season')
  expect(seasons[0]?.status).toBe('active')
  expect(a.body.wallet?.balance).toBeGreaterThan(0)
  expect(await ledgerMismatches(db(), seasons[0]?.id ?? 0)).toEqual([])
})
