/**
 * The casino over a stand-in network, for the bot's tests: the real Discord
 * function answers the bot's signed calls against the test's database, a
 * test can slow a path down, and every call is listed. Timers the bot sets
 * (a roulette round's close, a later ask for news) wait until a test runs
 * them.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import type { Context } from '@netlify/functions'

import { Casino } from '../../../bot/casino.ts'
import { discordApi } from '../../../server/features/discord/api.ts'
import { PREVIEW } from './bot-client.ts'
import type { Person } from './fake-discord.ts'

export function fakeCasino(secret: string) {
  /** Every call the bot made, as "METHOD /path". */
  const calls: string[] = []
  /** Every call the casino has answered, the same way. */
  const answered: string[] = []
  /** Paths the casino answers slowly, in milliseconds. */
  const slow = new Map<string, number>()
  /** Work the casino left running after answering, such as live publishes. */
  const pending: Promise<unknown>[] = []

  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const request = new Request(url, init)
    const { pathname } = new URL(request.url)
    calls.push(`${request.method} ${pathname}`)
    const wait = slow.get(pathname)
    if (wait) await sleep(wait)
    if (!pathname.startsWith('/api/discord/')) return new Response('Not found', { status: 404 })
    const context = {
      ip: '203.0.113.9',
      params: {},
      deploy: PREVIEW,
      waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
    } as unknown as Context
    const response = await discordApi(request, context)
    answered.push(`${request.method} ${pathname}`)
    return response
  }) as typeof fetch

  return {
    calls,
    answered,
    slow,
    pending,
    casino: new Casino({ url: 'https://casino.test', secret, fetcher }),
  }
}

/** Timers the bot sets, run when a test says. */
export class Timers {
  private readonly queue: { ms: number; run: () => void; cancelled: boolean }[] = []

  readonly later = (ms: number, run: () => void) => {
    const timer = { ms, run, cancelled: false }
    this.queue.push(timer)
    return { cancel: () => void (timer.cancelled = true) }
  }

  /** How many timers wait to run. */
  get waiting(): number {
    return this.queue.filter((timer) => !timer.cancelled).length
  }

  /** Runs every timer set so far; those they set wait for the next call. Returns how many ran. */
  runAll(): number {
    const due = this.queue.splice(0).filter((timer) => !timer.cancelled)
    for (const timer of due) timer.run()
    return due.length
  }
}

/** A member of the server, with the given roles. */
export function person(id: string, name: string, roles: string[]): Person {
  return { id, username: name.toLowerCase(), displayName: name, roles }
}
