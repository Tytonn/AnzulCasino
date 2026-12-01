/**
 * The bot's settings (bot/config.ts), which say in plain words what is
 * missing or wrong, and its emojis (bot/emojis.ts): one picture for each
 * card and the back, the coin's faces and each roulette number, small
 * enough for Discord, uploaded once per app.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ClientApplication } from 'discord.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ALL_CARDS,
  CARD_ART_VERSION,
  CARDS_DIR,
  cardAsText,
  emojiName,
} from '../../../bot/cards.ts'
import { ConfigError, readConfig, signInProblem } from '../../../bot/config.ts'
import {
  ART,
  artName,
  BotEmojis,
  coinAsText,
  pocketAsText,
  textEmojis,
} from '../../../bot/emojis.ts'

const GOOD = {
  DISCORD_TOKEN: 'token-from-the-portal',
  BOT_API_SECRET: 'x'.repeat(40),
  CASINO_URL: 'https://deploy-preview-23--playanzul.netlify.app/',
  DISCORD_CHANNEL_ID: '1234567890123456789',
  DISCORD_ROLE_ID: '987654321098765432',
}

function problems(env: Record<string, string | undefined>): string[] {
  try {
    readConfig(env)
    return []
  } catch (error) {
    if (error instanceof ConfigError) return error.problems
    throw error
  }
}

describe('settings', () => {
  it('reads every setting, trimmed, and the address without its slash', () => {
    expect(readConfig({ ...GOOD, DISCORD_TOKEN: '  token-from-the-portal \n' })).toEqual({
      token: 'token-from-the-portal',
      secret: 'x'.repeat(40),
      casinoUrl: 'https://deploy-preview-23--playanzul.netlify.app',
      channelId: '1234567890123456789',
      roleId: '987654321098765432',
    })
    expect(readConfig({ ...GOOD, CASINO_URL: 'http://localhost:8888' }).casinoUrl).toBe(
      'http://localhost:8888',
    )
  })

  it('lists everything missing at once, in plain words', () => {
    expect(problems({})).toEqual([
      "DISCORD_TOKEN is missing: the bot's token from the Discord developer portal.",
      'BOT_API_SECRET is missing: the same secret the deploy preview has in Netlify.',
      "CASINO_URL is missing: the deploy preview's address.",
      'DISCORD_CHANNEL_ID is missing: the id of the channel to play in.',
      'DISCORD_ROLE_ID is missing: the id of the role players need.',
    ])
  })

  it('refuses a short secret, an address with a path or plain http, and ids that are not ids', () => {
    expect(problems({ ...GOOD, BOT_API_SECRET: 'short' })).toEqual([
      'BOT_API_SECRET is too short: use 32 characters or more.',
    ])
    for (const url of [
      'https://deploy-preview-23--playanzul.netlify.app/api',
      'http://deploy-preview-23--playanzul.netlify.app',
      'deploy-preview-23--playanzul.netlify.app',
    ]) {
      expect(problems({ ...GOOD, CASINO_URL: url }), url).toHaveLength(1)
    }
    expect(
      problems({ ...GOOD, DISCORD_CHANNEL_ID: '#casino', DISCORD_ROLE_ID: '@Players' }),
    ).toEqual([
      'DISCORD_CHANNEL_ID should be a long number. Copy it with Developer Mode on.',
      'DISCORD_ROLE_ID should be a long number. Copy it with Developer Mode on.',
    ])
  })

  it('says what to fix in the developer portal when Discord will not have the bot', () => {
    const token = new Error('An invalid token was provided.')
    Object.assign(token, { code: 'TokenInvalid' })
    for (const problem of [token, 4004, new Error('Authentication failed')]) {
      expect(signInProblem(problem)).toMatch(/^Discord refused the token\. .*Bot > Reset Token/)
    }
    for (const problem of [new Error('Used disallowed intents'), 4014]) {
      expect(signInProblem(problem)).toMatch(/^Discord refused the Message Content intent\./)
    }
    expect(signInProblem(4013)).toBe('Discord closed the connection for good (code 4013).')
    expect(signInProblem(new Error('getaddrinfo ENOTFOUND discord.com'))).toBe(
      'Could not sign in to Discord: getaddrinfo ENOTFOUND discord.com',
    )
  })

  it('never puts the token or the secret in its message', () => {
    try {
      readConfig({ ...GOOD, CASINO_URL: 'nope' })
      expect.unreachable()
    } catch (error) {
      expect(String(error)).not.toContain(GOOD.DISCORD_TOKEN)
      expect(String(error)).not.toContain(GOOD.BOT_API_SECRET)
    }
  })
})

/** The width and height in a PNG's header. */
function pngSize(png: Buffer) {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

describe('emojis', () => {
  it('has a 128-pixel picture under Discord’s 256 KiB for each card, coin face and number', async () => {
    expect(ALL_CARDS).toHaveLength(53)
    expect(ART.cards.dir).toBe(CARDS_DIR)
    expect(ART.coins.keys).toEqual(['heads', 'tails', 'edge'])
    expect(ART.pockets.keys).toHaveLength(37)
    for (const set of Object.values(ART)) {
      for (const key of set.keys) {
        const png = await readFile(join(set.dir, `${key}.png`))
        expect(png.subarray(1, 4).toString(), key).toBe('PNG')
        expect(pngSize(png), key).toEqual({ width: 128, height: 128 })
        expect(png.length, key).toBeLessThan(256 * 1024)
        expect(artName(set, key)).toMatch(/^[a-zA-Z0-9_]{2,32}$/)
      }
    }
    // Every set has its own letter: an old version is told apart from another set's.
    expect(new Set(Object.values(ART).map((set) => set.letter)).size).toBe(3)
  })

  it('names each emoji after its card and the art version, within Discord’s rules', () => {
    expect(emojiName('As')).toBe(`c${CARD_ART_VERSION}_As`)
    expect(emojiName('back')).toBe(`c${CARD_ART_VERSION}_back`)
    for (const card of ALL_CARDS) expect(emojiName(card)).toMatch(/^[a-zA-Z0-9_]{2,32}$/)
  })

  it('writes a card, the coin and a number as text until their emojis are there', () => {
    expect(cardAsText('As')).toBe('`A♠`')
    expect(cardAsText('Th')).toBe('`10♥`')
    expect(cardAsText('back')).toBe('`??`')
    expect(coinAsText('heads')).toBe('👑')
    expect(coinAsText('tails')).toBe('⭐')
    expect(coinAsText('edge')).toBe('🪙')
    expect(pocketAsText(0)).toBe('🟢 0')
    expect(pocketAsText(17)).toBe('⚫ 17')
    expect(pocketAsText(32)).toBe('🔴 32')
    const fresh = new BotEmojis()
    expect([fresh.card('Qd'), fresh.coin('heads'), fresh.pocket(1)]).toEqual([
      textEmojis.card('Qd'),
      textEmojis.coin('heads'),
      textEmojis.pocket(1),
    ])
  })

  describe('uploading', () => {
    beforeEach(() => {
      vi.spyOn(console, 'info').mockImplementation(() => undefined)
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    /** An app that owns these emojis, and records what the bot does to them. */
    function app(owned: string[], refuse: string[] = []) {
      const deleted: string[] = []
      const created: string[] = []
      let next = 1000
      const emoji = (name: string) => ({
        id: String(next++),
        name,
        delete: async () => void deleted.push(name),
      })
      const ownedEmojis = new Map(owned.map((name) => [name, emoji(name)]))
      const application = {
        emojis: {
          fetch: async () => ownedEmojis,
          create: async ({ name }: { attachment: Buffer; name: string }) => {
            if (refuse.includes(name)) throw new Error('Maximum number of emojis reached')
            created.push(name)
            return emoji(name)
          },
        },
      } as unknown as ClientApplication
      return { application, deleted, created }
    }

    it('uploads the art the app is missing, deletes older art, and draws the rest as emojis', async () => {
      const oldCard = 'c0_As'
      const oldCoin = 'k0_heads'
      const have = emojiName('As')
      const { application, deleted, created } = app([oldCard, oldCoin, have, 'party'])
      const emojis = new BotEmojis()
      await emojis.sync(application)
      expect(deleted).toEqual([oldCard, oldCoin])
      expect(created).toHaveLength(53 + 3 + 37 - 1)
      expect(created).not.toContain(have)
      expect(created).toContain('k1_edge')
      expect(created).toContain('r1_36')
      expect(emojis.ready).toBeGreaterThanOrEqual(93)
      expect(emojis.card('As')).toMatch(new RegExp(`^<:${have}:\\d+>$`))
      expect(emojis.card('back')).toMatch(/^<:c\d+_back:\d+>$/)
      expect(emojis.coin('tails')).toMatch(/^<:k1_tails:\d+>$/)
      expect(emojis.pocket(0)).toMatch(/^<:r1_0:\d+>$/)
    })

    it('keeps going when Discord refuses one, and draws that one as text', async () => {
      const { application } = app([], [emojiName('Kc'), 'r1_17'])
      const emojis = new BotEmojis()
      await emojis.sync(application)
      expect(emojis.card('Kc')).toBe('`K♣`')
      expect(emojis.card('Kd')).toMatch(/^<:/)
      expect(emojis.pocket(17)).toBe('⚫ 17')
      expect(emojis.pocket(18)).toMatch(/^<:/)
      expect(console.error).toHaveBeenCalledTimes(2)
    })
  })
})
