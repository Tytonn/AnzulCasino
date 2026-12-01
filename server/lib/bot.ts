/**
 * Signed requests from the Discord bot (Tyton, Dec 1, 2026). The bot (bot/)
 * is one more client of the API: it signs each request with BOT_API_SECRET
 * and names the Discord member it acts for (shared/features/discord.ts).
 * createApi() checks the signature here, then treats that member's player
 * like a signed-in one on `user` routes; `bot` routes take the bot itself.
 *
 * Signed requests are refused on the live site. They work only where the
 * database is a copy, like the test accounts: deploy previews, branch
 * deploys and local development. So a leaked secret cannot touch real chips.
 * The secret lives in Netlify's environment variables for deploy previews and
 * in the bot's host, never in the repo.
 *
 * The bot signs with signBotRequest() from here, so both sides share one
 * definition. This file needs no database, which keeps the bot's imports small.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

import {
  BOT_CLOCK_WINDOW_MS,
  BOT_HEADERS,
  BOT_SIGNATURE_VERSION,
  type CanonicalRequest,
  canonicalRequest,
  SNOWFLAKE_PATTERN,
} from '../../shared/features/discord.ts'
import { type DeployInfo, usesCopyDatabase } from './deploy.ts'
import { env } from './env.ts'
import { ApiError, unauthorized } from './errors.ts'

/** A secret shorter than this is refused as a setup mistake. */
const MIN_SECRET_LENGTH = 32

/** What a verified request says about itself. */
export interface BotRequest {
  /** The Discord member it acts for, or null for the bot's own requests. */
  discordId: string | null
}

/** Whether the request carries the bot's signature at all. */
export function isBotRequest(req: Request): boolean {
  return req.headers.has(BOT_HEADERS.signature)
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** The signature header's value: `v1=` and the HMAC-SHA256 of the canonical text, in hex. */
export function botSignature(secret: string, request: CanonicalRequest): string {
  const mac = createHmac('sha256', secret).update(canonicalRequest(request)).digest('hex')
  return `${BOT_SIGNATURE_VERSION}=${mac}`
}

export interface BotRequestToSign {
  secret: string
  method: string
  /** The path and the query string. */
  path: string
  /** The raw body exactly as sent; empty for a GET. */
  body: string
  /** The Discord member it acts for, or null for the bot's own requests. */
  discordId: string | null
  /** Unix milliseconds; now by default. */
  now?: number
}

/** The headers that sign a request from the bot. */
export function signBotRequest(request: BotRequestToSign): Record<string, string> {
  const time = String(request.now ?? Date.now())
  const user = request.discordId ?? ''
  return {
    [BOT_HEADERS.time]: time,
    [BOT_HEADERS.user]: user,
    [BOT_HEADERS.signature]: botSignature(request.secret, {
      method: request.method,
      path: request.path,
      time,
      user,
      bodyHash: sha256Hex(request.body),
    }),
  }
}

function botOff(message: string): ApiError {
  return new ApiError(403, 'bot_off', message)
}

/**
 * Checks a signed request and returns who it acts for. `body` is the raw
 * body as received (empty for a GET). Throws a 403 where signed requests are
 * off and a 401 for a signature that does not check out.
 */
export function verifyBotRequest(
  req: Request,
  body: string,
  deploy: DeployInfo | null,
  now = Date.now(),
): BotRequest {
  if (!usesCopyDatabase(deploy)) {
    throw botOff('The Discord bot works only on deploy previews, never on the live site.')
  }
  const secret = env('BOT_API_SECRET')
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw botOff(
      `This deploy has no BOT_API_SECRET of ${MIN_SECRET_LENGTH} characters or more. Set it for deploy previews in Netlify, then redeploy.`,
    )
  }

  const time = req.headers.get(BOT_HEADERS.time) ?? ''
  const user = req.headers.get(BOT_HEADERS.user) ?? ''
  const signature = req.headers.get(BOT_HEADERS.signature) ?? ''
  const sentAt = Number(time)
  if (!/^\d{13}$/.test(time) || Math.abs(now - sentAt) > BOT_CLOCK_WINDOW_MS) {
    throw unauthorized("The bot's request is too old or its clock is off.")
  }
  if (user !== '' && !SNOWFLAKE_PATTERN.test(user)) {
    throw unauthorized('The bot named a Discord member that is not a Discord id.')
  }

  const url = new URL(req.url)
  const expected = botSignature(secret, {
    method: req.method,
    path: url.pathname + url.search,
    time,
    user,
    bodyHash: sha256Hex(body),
  })
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw unauthorized("The bot's signature does not match. Check BOT_API_SECRET on both sides.")
  }
  return { discordId: user === '' ? null : user }
}
