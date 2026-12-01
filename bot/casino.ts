/**
 * The casino's API as the bot calls it (server/lib/bot.ts): every request
 * signed for the Discord member it acts for, the member joined to the casino
 * the first time they play, each call timed for the log, and a call the
 * network dropped sent once more with the same idempotency key, so nothing
 * happens twice.
 *
 * The bot names the games' own routes (/api/blackjack/deal) and reaches
 * them through the Discord function (/api/discord/blackjack/deal), so one
 * warm function answers every call (server/features/discord/api.ts).
 *
 * Its connections to the casino stay open between calls (KEEP_ALIVE_MS), so
 * a click a few seconds after the last one does not wait for a handshake.
 */
import { Agent, fetch as undiciFetch } from 'undici'

import { signBotRequest } from '../server/lib/bot.ts'
import type { DiscordJoined } from '../shared/features/discord.ts'

/** A Discord member as the casino needs them. */
export interface Member {
  id: string
  /** Their Discord username. */
  username: string
  /** Their name in the server. */
  displayName: string
}

/** A refusal or failure, with the casino's own code and plain-word message. */
export class CasinoError extends Error {
  readonly status: number
  readonly code: string
  readonly extra: Record<string, unknown>

  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.name = 'CasinoError'
    this.status = status
    this.code = code
    this.extra = extra
  }

  /** A refusal the player can act on (a bet too big, a cooldown), not a failure. */
  get refusal(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 401 && this.status !== 403
  }
}

/** One call, for the timing log. */
export interface CallRecord {
  ms: number
  /** Time inside the function, from its Server-Timing header. */
  serverMs: number | null
  /** Seconds since the bot's previous call finished, or null for its first. */
  idleSeconds: number | null
}

export interface CallSink {
  record(call: CallRecord): void
  /** The casino took the member in on the way: their first command, or their first this season. */
  joined?(joined: DiscordJoined): void
}

export interface CallOptions {
  /** The member the request acts for; null for the bot's own. */
  member: Member | null
  body?: unknown
  /** The idempotency key of a chip-moving request. */
  key?: string
  sink?: CallSink
}

/**
 * How long a quiet connection to the casino stays open for the next call.
 * A new one costs a TCP and TLS handshake, and Node's own fetch closes a
 * connection after 4 quiet seconds, so most clicks paid for one (about 0.4 s
 * more on the preview). The preview kept quiet connections at least 25 s.
 * One the casino closed while a request was on its way is the dropped call
 * that send() tries once more.
 */
export const KEEP_ALIVE_MS = 25_000

/** The casino's answer: as much of a fetch Response as the bot reads. */
export interface CasinoResponse {
  status: number
  ok: boolean
  headers: { get(name: string): string | null }
  text(): Promise<string>
  body: { cancel(): Promise<void> } | null
}

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<CasinoResponse>

/** fetch over connections that stay open `keepAliveMs` between calls. */
export function keepAliveFetcher(keepAliveMs = KEEP_ALIVE_MS): Fetcher {
  const dispatcher = new Agent({ keepAliveTimeout: keepAliveMs, keepAliveMaxTimeout: keepAliveMs })
  return (url, init) => undiciFetch(url, { ...init, dispatcher })
}

/** Reads `app;dur=123` from a Server-Timing header. */
export function serverTiming(header: string | null): number | null {
  const match = header && /(?:^|,)\s*app;dur=(\d+(?:\.\d+)?)/.exec(header)
  return match ? Math.round(Number(match[1])) : null
}

/** A body as JSON, or null when it is empty or not JSON (such as an HTML error page). */
function parseJson(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** A game route, as the Discord function serves it: /api/blackjack/deal -> /api/discord/blackjack/deal. */
export function viaDiscord(path: string): string {
  return path.startsWith('/api/discord/') ? path : path.replace(/^\/api\//, '/api/discord/')
}

/** Gateway errors from Netlify's edge: the request may not have reached the function. */
const RETRY_STATUSES = new Set([502, 503, 504])

/**
 * A path under the Discord function that it does not serve. Asking for it
 * starts the function if it has gone cold, and it answers 404 at once,
 * before anything reads the database, so the database sleeps on.
 */
export const WARM_PATH = '/api/discord/warm'

export class Casino {
  /** When the last call finished: how long the casino sat idle before the next one. */
  private lastCallEndedAt: number | null = null
  /** Calls the casino answered, refusals included: its database was awake for each. */
  calls = 0
  private readonly url: string
  private readonly secret: string
  private readonly fetcher: Fetcher
  private readonly timeoutMs: number

  constructor(options: { url: string; secret: string; fetcher?: Fetcher; timeoutMs?: number }) {
    this.url = options.url.replace(/\/+$/, '')
    this.secret = options.secret
    this.fetcher = options.fetcher ?? keepAliveFetcher()
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  /** Seconds since the bot's last call to the casino finished, or null before its first. */
  quietSeconds(now = Date.now()): number | null {
    return this.lastCallEndedAt === null ? null : (now - this.lastCallEndedAt) / 1000
  }

  /**
   * Starts the casino's function if it has gone cold (WARM_PATH), so the
   * command a member is typing finds it ready, with a connection open. It
   * does not count as a call: the database may still be asleep. Never throws.
   */
  async warm(): Promise<void> {
    try {
      const res = await this.fetcher(this.url + WARM_PATH, {
        method: 'GET',
        headers: {},
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      await res.body?.cancel().catch(() => undefined)
    } catch {
      // A warm-up that fails changes nothing; the command will start the function itself.
    }
  }

  /**
   * Calls the API for a member, joining them to the casino first if it does
   * not know them yet or they have no wallet this season.
   */
  async call<T>(method: 'GET' | 'POST', path: string, options: CallOptions): Promise<T> {
    try {
      return await this.send<T>(method, path, options)
    } catch (error) {
      const unknownMember =
        error instanceof CasinoError && (error.code === 'not_linked' || error.code === 'no_wallet')
      if (!options.member || !unknownMember) throw error
      await this.join(options.member, options.sink)
      return this.send<T>(method, path, options)
    }
  }

  /** Joins in flight, by member: two calls at once for a new member join them once. */
  private readonly joining = new Map<string, Promise<DiscordJoined>>()

  join(member: Member, sink?: CallSink): Promise<DiscordJoined> {
    const already = this.joining.get(member.id)
    if (already) return already
    const joined = this.send<DiscordJoined>('POST', '/api/discord/join', {
      member,
      body: { username: member.username, displayName: member.displayName },
      sink,
    })
      .then((answer) => {
        // Told once, to the call that asked: two first commands at once share one join.
        sink?.joined?.(answer)
        return answer
      })
      .finally(() => this.joining.delete(member.id))
    this.joining.set(member.id, joined)
    return joined
  }

  private async send<T>(method: 'GET' | 'POST', route: string, options: CallOptions): Promise<T> {
    const body = options.body === undefined ? '' : JSON.stringify(options.body)
    const path = viaDiscord(route)
    for (let attempt = 1; ; attempt++) {
      const headers: Record<string, string> = signBotRequest({
        secret: this.secret,
        method,
        path,
        body,
        discordId: options.member?.id ?? null,
      })
      if (options.body !== undefined) headers['content-type'] = 'application/json'
      if (options.key) headers['idempotency-key'] = options.key

      const startedAt = Date.now()
      const idleSeconds =
        this.lastCallEndedAt === null
          ? null
          : Math.max(0, Math.floor((startedAt - this.lastCallEndedAt) / 1000))
      let res: CasinoResponse
      try {
        res = await this.fetcher(this.url + path, {
          method,
          headers,
          body: options.body === undefined ? undefined : body,
          signal: AbortSignal.timeout(this.timeoutMs),
        })
      } catch (error) {
        options.sink?.record({ ms: Date.now() - startedAt, serverMs: null, idleSeconds })
        if (attempt < 2) continue
        throw new CasinoError(0, 'unreachable', 'The casino did not answer.', {
          cause: String(error),
        })
      }
      this.lastCallEndedAt = Date.now()
      this.calls += 1
      options.sink?.record({
        ms: this.lastCallEndedAt - startedAt,
        serverMs: serverTiming(res.headers.get('server-timing')),
        idleSeconds,
      })
      if (RETRY_STATUSES.has(res.status) && attempt < 2) {
        // Let the connection go before trying again.
        await res.body?.cancel().catch(() => undefined)
        continue
      }

      const json = parseJson(await res.text())
      if (!res.ok) {
        const error = (json as { error?: Record<string, unknown> } | null)?.error ?? {}
        const code = typeof error.code === 'string' ? error.code : `http_${res.status}`
        const message =
          typeof error.message === 'string' ? error.message : `The casino answered ${res.status}.`
        throw new CasinoError(res.status, code, message, error)
      }
      return json as T
    }
  }
}
