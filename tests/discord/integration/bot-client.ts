/**
 * Calls an API handler the way the Discord bot does: signed with
 * BOT_API_SECRET and naming the Discord member it acts for (server/lib/bot.ts).
 *
 *   const bot = botClient(blackjackApi, { secret })
 *   await bot.post('/api/blackjack/deal', { bet: '25' }, MEMBER, { 'idempotency-key': key })
 */
import type { Context } from '@netlify/functions'

import type { DeployInfo } from '../../../server/lib/deploy.ts'
import { signBotRequest } from '../../../server/lib/bot.ts'

type Handler = (req: Request, context: Context) => Promise<Response>

export const PREVIEW: DeployInfo = { context: 'deploy-preview', id: 'preview-1', published: false }

export interface BotClientOptions {
  secret: string
  deploy?: DeployInfo | null
  /** Signs this body instead of the one sent, to test tampering. */
  signBody?: string
  /** Signs this path instead of the one called. */
  signPath?: string
  /** The signature's time, in Unix milliseconds. */
  now?: number
}

export function botClient(handler: Handler, options: BotClientOptions) {
  const pending: Promise<unknown>[] = []

  async function call<T>(
    method: string,
    path: string,
    discordId: string | null,
    body?: unknown,
    extra: Record<string, string> = {},
  ) {
    const text = body === undefined ? '' : JSON.stringify(body)
    const headers = new Headers({
      ...signBotRequest({
        secret: options.secret,
        method,
        path: options.signPath ?? path,
        body: options.signBody ?? text,
        discordId,
        now: options.now,
      }),
      ...extra,
    })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const req = new Request(`http://localhost${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : text,
    })
    const context = {
      ip: '203.0.113.9',
      params: {},
      deploy: options.deploy === undefined ? PREVIEW : options.deploy,
      waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
    } as unknown as Context
    const res = await handler(req, context)
    const raw = await res.text()
    return { status: res.status, body: (raw ? JSON.parse(raw) : null) as T, headers: res.headers }
  }

  return {
    get: <T = any>(path: string, discordId: string | null) => call<T>('GET', path, discordId),
    post: <T = any>(
      path: string,
      body: unknown,
      discordId: string | null,
      headers?: Record<string, string>,
    ) => call<T>('POST', path, discordId, body, headers),
    /** Waits for work the handlers passed to waitUntil, such as live publishes. */
    settle: () => Promise.all(pending.splice(0)),
  }
}
