/**
 * The bot's warm-up (bot/casino.ts, WARM_PATH) starts the Discord function
 * without waking the database: the function answers that path before
 * anything reads it, where a real call reads it first thing.
 */
import type { Context } from '@netlify/functions'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { WARM_PATH } from '../../../bot/casino.ts'
import { signBotRequest } from '../../../server/lib/bot.ts'

const reads = vi.hoisted(() => ({ count: 0 }))

vi.mock('../../../server/lib/db.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  db: () => {
    reads.count++
    throw new Error('The database was asked for')
  },
}))

const { discordApi } = await import('../../../server/features/discord/api.ts')

const SECRET = 'a-test-secret-that-is-long-enough-to-pass'
const context = {
  ip: '203.0.113.9',
  params: {},
  deploy: { context: 'deploy-preview', id: 'preview-1', published: false },
  waitUntil: () => undefined,
} as unknown as Context

const saved = process.env.BOT_API_SECRET
beforeEach(() => {
  process.env.BOT_API_SECRET = SECRET
  reads.count = 0
})
afterEach(() => {
  if (saved === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = saved
})

it('answers the warm-up at once, without the database', async () => {
  const res = await discordApi(new Request(`https://casino.test${WARM_PATH}`), context)
  expect(res.status).toBe(404)
  expect(reads.count).toBe(0)

  // Where a real call from the bot reads it first thing.
  const headers = signBotRequest({
    secret: SECRET,
    method: 'GET',
    path: '/api/discord/hello',
    body: '',
    discordId: null,
  })
  const hello = await discordApi(
    new Request('https://casino.test/api/discord/hello', { headers }),
    context,
  )
  expect(hello.status).toBeGreaterThanOrEqual(500)
  expect(reads.count).toBeGreaterThan(0)
})
