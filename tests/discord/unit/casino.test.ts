/**
 * The bot's way of calling the casino (bot/casino.ts), against a stand-in
 * for the network: every request signed so the casino's own check passes,
 * a member joined the first time they play, a dropped request sent once more
 * with the same idempotency key, and refusals kept in the casino's words.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  type CallRecord,
  Casino,
  CasinoError,
  keepAliveFetcher,
  serverTiming,
  viaDiscord,
} from '../../../bot/casino.ts'
import { verifyBotRequest } from '../../../server/lib/bot.ts'
import type { DeployInfo } from '../../../server/lib/deploy.ts'

const SECRET = 'a-test-secret-that-is-long-enough-to-pass'
const PREVIEW: DeployInfo = { context: 'deploy-preview', id: 'preview-1', published: false }
const MEMBER = { id: '412345678901234567', username: 'tyton', displayName: 'Tyton' }

interface Sent {
  method: string
  path: string
  headers: Headers
  body: string
  request: Request
}

/** A network that answers each call with the next reply in the list. */
function network(...replies: (Response | Error | ((sent: Sent) => Response))[]) {
  const sent: Sent[] = []
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const request = new Request(url, init)
    const body = typeof init?.body === 'string' ? init.body : ''
    const call = {
      method: request.method,
      path: new URL(request.url).pathname,
      headers: request.headers,
      body,
      request,
    }
    sent.push(call)
    const reply = replies.shift()
    if (!reply) throw new Error(`No reply set for ${call.method} ${call.path}`)
    if (reply instanceof Error) throw reply
    return typeof reply === 'function' ? reply(call) : reply
  }) as typeof fetch
  return { sent, fetcher }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
const refusal = (status: number, code: string, message: string, extra = {}) =>
  json(status, { error: { code, message, ...extra } })

const casino = (fetcher: typeof fetch) =>
  new Casino({
    url: 'https://deploy-preview-23--playanzul.netlify.app/',
    secret: SECRET,
    fetcher,
  })

const saved = process.env.BOT_API_SECRET
beforeEach(() => {
  process.env.BOT_API_SECRET = SECRET
})
afterEach(() => {
  if (saved === undefined) delete process.env.BOT_API_SECRET
  else process.env.BOT_API_SECRET = saved
})

describe('signed requests', () => {
  it('signs each request so the casino’s own check passes, for the member it acts for', async () => {
    const { sent, fetcher } = network(json(200, { ok: true }), json(200, { ok: true }))
    const api = casino(fetcher)
    await api.call('POST', '/api/blackjack/deal', {
      member: MEMBER,
      body: { bet: '100' },
      key: 'dc-1',
    })
    await api.call('GET', '/api/discord/hello', { member: null })

    const [deal, hello] = sent
    expect(deal?.request.url).toBe(
      'https://deploy-preview-23--playanzul.netlify.app/api/discord/blackjack/deal',
    )
    expect(deal?.headers.get('idempotency-key')).toBe('dc-1')
    expect(deal?.headers.get('content-type')).toBe('application/json')
    expect(deal?.body).toBe('{"bet":"100"}')
    expect(verifyBotRequest(deal!.request, deal!.body, PREVIEW)).toEqual({ discordId: MEMBER.id })
    expect(verifyBotRequest(hello!.request, '', PREVIEW)).toEqual({ discordId: null })
    expect(hello?.headers.has('idempotency-key')).toBe(false)
  })

  it('makes a signature the live site and a wrong secret refuse', async () => {
    const { sent, fetcher } = network(json(200, {}))
    await casino(fetcher).call('GET', '/api/discord/balance', { member: MEMBER })
    const [call] = sent
    const live: DeployInfo = { context: 'production', id: 'live', published: true }
    expect(() => verifyBotRequest(call!.request, '', live)).toThrow(/never on the live site/)
    process.env.BOT_API_SECRET = 'another-secret-that-is-long-enough-too'
    expect(() => verifyBotRequest(call!.request, '', PREVIEW)).toThrow(/does not match/)
  })
})

describe('one function for every call', () => {
  it('reaches the games’ routes through the Discord function', () => {
    expect(viaDiscord('/api/blackjack/deal')).toBe('/api/discord/blackjack/deal')
    expect(viaDiscord('/api/economy/work')).toBe('/api/discord/economy/work')
    expect(viaDiscord('/api/discord/balance')).toBe('/api/discord/balance')
  })
})

describe('members new to the casino', () => {
  it('joins a member the casino does not know, then sends the request again with the same key', async () => {
    const { sent, fetcher } = network(
      refusal(401, 'not_linked', 'No player for this Discord member yet.'),
      json(200, { created: true }),
      json(200, { round: { id: 7 } }),
    )
    const play = await casino(fetcher).call<{ round: { id: number } }>(
      'POST',
      '/api/blackjack/deal',
      { member: MEMBER, body: { bet: '100' }, key: 'dc-2' },
    )
    expect(play.round.id).toBe(7)
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([
      'POST /api/discord/blackjack/deal',
      'POST /api/discord/join',
      'POST /api/discord/blackjack/deal',
    ])
    expect(JSON.parse(sent[1]!.body)).toEqual({ username: 'tyton', displayName: 'Tyton' })
    expect(verifyBotRequest(sent[1]!.request, sent[1]!.body, PREVIEW)).toEqual({
      discordId: MEMBER.id,
    })
    expect(sent[0]?.headers.get('idempotency-key')).toBe('dc-2')
    expect(sent[2]?.headers.get('idempotency-key')).toBe('dc-2')
  })

  it('joins a known member to a new season the same way', async () => {
    const { sent, fetcher } = network(
      refusal(409, 'no_wallet', 'No wallet this season.'),
      json(200, { created: false }),
      json(200, { balance: 1000 }),
    )
    await casino(fetcher).call('GET', '/api/discord/balance', { member: MEMBER })
    expect(sent.map((s) => s.path)).toEqual([
      '/api/discord/balance',
      '/api/discord/join',
      '/api/discord/balance',
    ])
  })

  it('never joins for the bot’s own requests', async () => {
    const { sent, fetcher } = network(refusal(401, 'not_linked', 'No player.'))
    await expect(
      casino(fetcher).call('GET', '/api/discord/hello', { member: null }),
    ).rejects.toThrow('No player.')
    expect(sent).toHaveLength(1)
  })
})

describe('a network that drops a request', () => {
  it('sends it once more, with the same key, when the network drops it', async () => {
    const { sent, fetcher } = network(new TypeError('fetch failed'), json(200, { ok: true }))
    const records: CallRecord[] = []
    await casino(fetcher).call('POST', '/api/economy/work', {
      member: MEMBER,
      body: {},
      key: 'dc-3',
      sink: { record: (call) => void records.push(call) },
    })
    expect(sent).toHaveLength(2)
    expect(sent.map((s) => s.headers.get('idempotency-key'))).toEqual(['dc-3', 'dc-3'])
    expect(records).toHaveLength(2)
  })

  it('sends it once more after a gateway error from Netlify’s edge', async () => {
    const { sent, fetcher } = network(
      new Response('Bad gateway', { status: 502 }),
      json(200, { ok: true }),
    )
    await expect(
      casino(fetcher).call('POST', '/api/economy/work', { member: MEMBER, body: {}, key: 'dc-4' }),
    ).resolves.toEqual({ ok: true })
    expect(sent).toHaveLength(2)
  })

  it('gives up after the second try', async () => {
    const dropped = network(new TypeError('fetch failed'), new TypeError('fetch failed'))
    const error = await casino(dropped.fetcher)
      .call('GET', '/api/discord/balance', { member: MEMBER })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CasinoError)
    expect(error).toMatchObject({
      status: 0,
      code: 'unreachable',
      message: 'The casino did not answer.',
    })

    const gateway = network(
      new Response('', { status: 504 }),
      new Response('<html>Gateway timeout</html>', { status: 504 }),
    )
    const late = await casino(gateway.fetcher)
      .call('GET', '/api/discord/balance', { member: MEMBER })
      .catch((e: unknown) => e)
    expect(late).toMatchObject({
      status: 504,
      code: 'http_504',
      message: 'The casino answered 504.',
    })
    expect(gateway.sent).toHaveLength(2)
  })

  it('does not send a refusal again', async () => {
    const { sent, fetcher } = network(refusal(500, 'internal', 'Something broke.'))
    await expect(
      casino(fetcher).call('POST', '/api/economy/work', { member: MEMBER, body: {}, key: 'dc-5' }),
    ).rejects.toThrow('Something broke.')
    expect(sent).toHaveLength(1)
  })
})

describe('refusals', () => {
  it('keeps the casino’s code, words and details', async () => {
    const { fetcher } = network(
      refusal(429, 'cooldown', 'Work is cooling down.', { readyAt: '2026-12-01T03:05:00.000Z' }),
    )
    const error = (await casino(fetcher)
      .call('POST', '/api/economy/work', { member: MEMBER, body: {}, key: 'dc-6' })
      .catch((e: unknown) => e)) as CasinoError
    expect(error).toBeInstanceOf(CasinoError)
    expect(error.status).toBe(429)
    expect(error.code).toBe('cooldown')
    expect(error.message).toBe('Work is cooling down.')
    expect(error.extra.readyAt).toBe('2026-12-01T03:05:00.000Z')
    expect(error.refusal).toBe(true)
  })

  it('tells a refusal the player can act on from a bot that is set up wrong', () => {
    expect(new CasinoError(400, 'bet_too_big', '').refusal).toBe(true)
    expect(new CasinoError(409, 'round_open', '').refusal).toBe(true)
    expect(new CasinoError(401, 'unauthorized', '').refusal).toBe(false)
    expect(new CasinoError(403, 'bot_off', '').refusal).toBe(false)
    expect(new CasinoError(500, 'internal', '').refusal).toBe(false)
    expect(new CasinoError(0, 'unreachable', '').refusal).toBe(false)
  })
})

describe('timing each call', () => {
  it('records how long each call took, the time inside the function, and the idle time before it', async () => {
    const { fetcher } = network(json(200, {}, { 'server-timing': 'app;dur=12.6' }), json(200, {}))
    const api = casino(fetcher)
    const records: CallRecord[] = []
    const sink = { record: (call: CallRecord) => void records.push(call) }
    await api.call('GET', '/api/discord/hello', { member: null, sink })
    await api.call('GET', '/api/discord/hello', { member: null, sink })
    expect(records[0]).toMatchObject({ serverMs: 13, idleSeconds: null })
    expect(records[1]).toMatchObject({ serverMs: null, idleSeconds: 0 })
    expect(records.every((r) => r.ms >= 0)).toBe(true)
  })

  it('reads the function’s own time from Server-Timing', () => {
    expect(serverTiming('app;dur=123')).toBe(123)
    expect(serverTiming('cdn;dur=4, app;dur=56.5')).toBe(57)
    expect(serverTiming('cdn-cache;desc=MISS')).toBeNull()
    expect(serverTiming('myapp;dur=9')).toBeNull()
    expect(serverTiming(null)).toBeNull()
  })
})

describe('connections to the casino', () => {
  it('stay open between calls, past the 4 s after which Node’s fetch closes them', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
    server.keepAliveTimeout = 30_000
    let connections = 0
    server.on('connection', () => connections++)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/time`
    const call = async (fetcher: ReturnType<typeof keepAliveFetcher>) => {
      const res = await fetcher(url, {
        method: 'GET',
        headers: {},
        signal: AbortSignal.timeout(5000),
      })
      expect(await res.text()).toBe('{"ok":true}')
    }
    try {
      const open = keepAliveFetcher()
      await call(open)
      await sleep(4500)
      await call(open)
      expect(connections).toBe(1)

      // A shorter keep-alive closes it sooner.
      const brief = keepAliveFetcher(100)
      await call(brief)
      await sleep(400)
      await call(brief)
      expect(connections).toBe(3)
    } finally {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  }, 15_000)
})
