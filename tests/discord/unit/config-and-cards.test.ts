/**
 * The bot's settings (bot/config.ts), which say in plain words what is
 * missing or wrong, and its emojis (bot/emojis.ts): one picture for each
 * card and the back, the coin's faces, each roulette number, the games'
 * marks and the two that move, small enough for Discord, named in words,
 * uploaded once per app.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ClientApplication } from 'discord.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ALL_CARDS, CARDS_DIR, cardAsText, cardWords } from '../../../bot/cards.ts'
import { ConfigError, readConfig, signInProblem } from '../../../bot/config.ts'
import {
  ART,
  artFile,
  artName,
  BotEmojis,
  coinAsText,
  markAsText,
  motionAsText,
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

/** The width and height in a GIF's header. */
function gifSize(gif: Buffer) {
  return { width: gif.readUInt16LE(6), height: gif.readUInt16LE(8) }
}

describe('emojis', () => {
  it('has a 128-pixel picture under Discord’s 256 KiB for each card, coin face and number, and two that move', async () => {
    expect(ALL_CARDS).toHaveLength(53)
    expect(ART.cards.dir).toBe(CARDS_DIR)
    expect(ART.coins.keys).toEqual(['heads', 'tails', 'edge'])
    expect(ART.pockets.keys).toHaveLength(37)
    expect(ART.marks.keys).toEqual(['cards', 'wheel'])
    expect(ART.motion.keys).toEqual(['flip', 'roll'])
    for (const set of Object.values(ART)) {
      for (const key of set.keys) {
        const picture = await readFile(artFile(set, key))
        if ('animated' in set) {
          expect(artFile(set, key)).toBe(join(set.dir, `${key}.gif`))
          expect(picture.subarray(0, 6).toString(), key).toBe('GIF89a')
          expect(gifSize(picture), key).toEqual({ width: 128, height: 128 })
          // It loops for as long as it is on screen.
          expect(picture.includes('NETSCAPE2.0'), key).toBe(true)
        } else {
          expect(artFile(set, key)).toBe(join(set.dir, `${key}.png`))
          expect(picture.subarray(1, 4).toString(), key).toBe('PNG')
          expect(pngSize(picture), key).toEqual({ width: 128, height: 128 })
        }
        expect(picture.length, key).toBeLessThan(256 * 1024)
        expect(artName(set, key)).toMatch(/^[a-zA-Z0-9_]{2,32}$/)
      }
    }
  })

  it('names each emoji in words, which Discord shows on a hover and a screen reader reads', () => {
    expect(cardWords('As')).toBe('ace_of_spades')
    expect(cardWords('Th')).toBe('ten_of_hearts')
    expect(cardWords('2c')).toBe('two_of_clubs')
    expect(cardWords('back')).toBe('card_face_down')
    expect(artName(ART.cards, 'Qd')).toBe('queen_of_diamonds')
    expect(artName(ART.coins, 'heads')).toBe('coin_heads')
    expect(artName(ART.pockets, '0')).toBe('green_0')
    expect(artName(ART.pockets, '17')).toBe('black_17')
    expect(artName(ART.pockets, '32')).toBe('red_32')
    expect(artName(ART.marks, 'cards')).toBe('blackjack_cards')
    expect(artName(ART.marks, 'wheel')).toBe('roulette_wheel')
    expect(artName(ART.motion, 'flip')).toBe('coin_flipping')
    expect(artName(ART.motion, 'roll')).toBe('ball_rolling')
    // From a set's second art version on, the version follows the words.
    expect(artName({ ...ART.cards, version: 2 }, 'As')).toBe('ace_of_spades_v2')
    // Every name is Discord's kind, and no two pictures share one.
    const names = Object.values(ART).flatMap((set) =>
      set.keys.map((key: string) => artName(set as typeof ART.coins, key as 'heads')),
    )
    for (const name of names) expect(name).toMatch(/^[a-z0-9_]{2,32}$/)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toHaveLength(53 + 3 + 37 + 2 + 2)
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
    expect(motionAsText('flip')).toBe('🪙')
    expect(motionAsText('roll')).toBe('🎡')
    expect(markAsText('cards')).toBe('🃏')
    expect(markAsText('wheel')).toBe('🎡')
    expect(markAsText('coin')).toBe('🪙')
    const fresh = new BotEmojis()
    expect([
      fresh.card('Qd'),
      fresh.coin('heads'),
      fresh.pocket(1),
      fresh.moving('flip'),
      fresh.moving('roll'),
      fresh.mark('cards'),
      fresh.mark('wheel'),
      fresh.mark('coin'),
    ]).toEqual([
      textEmojis.card('Qd'),
      textEmojis.coin('heads'),
      textEmojis.pocket(1),
      textEmojis.moving('flip'),
      textEmojis.moving('roll'),
      textEmojis.mark('cards'),
      textEmojis.mark('wheel'),
      textEmojis.mark('coin'),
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
      /** What each upload sent, by emoji name. */
      const sent = new Map<string, string>()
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
          create: async ({ attachment, name }: { attachment: string; name: string }) => {
            if (refuse.includes(name)) throw new Error('Maximum number of emojis reached')
            created.push(name)
            sent.set(name, attachment)
            return emoji(name)
          },
        },
      } as unknown as ClientApplication
      return { application, deleted, created, sent }
    }

    it('uploads the art the app is missing, deletes older art, and draws the rest as emojis', async () => {
      // Named before the bot named its pictures in words.
      const lettered = ['c1_As', 'k1_heads', 'r1_17', 'w1_wheel', 'm1_flip']
      const have = 'ace_of_spades'
      const { application, deleted, created, sent } = app([...lettered, have, 'party'])
      const emojis = new BotEmojis()
      await emojis.sync(application)
      expect(deleted).toEqual(lettered)
      expect(created).toHaveLength(53 + 3 + 37 + 2 + 2 - 1)
      expect(created).not.toContain(have)
      expect(created).toContain('coin_edge')
      expect(created).toContain('red_36')
      expect(created).toContain('blackjack_cards')
      expect(created).toContain('coin_flipping')
      expect(emojis.ready).toBeGreaterThanOrEqual(97)
      expect(emojis.card('As')).toMatch(/^<:ace_of_spades:\d+>$/)
      expect(emojis.card('back')).toMatch(/^<:card_face_down:\d+>$/)
      expect(emojis.coin('tails')).toMatch(/^<:coin_tails:\d+>$/)
      expect(emojis.pocket(0)).toMatch(/^<:green_0:\d+>$/)
      expect(emojis.mark('cards')).toMatch(/^<:blackjack_cards:\d+>$/)
      expect(emojis.mark('wheel')).toMatch(/^<:roulette_wheel:\d+>$/)
      // The coin's mark is its heads.
      expect(emojis.mark('coin')).toMatch(/^<:coin_heads:\d+>$/)
      // The two that move are written with an `a`, or Discord shows them standing still.
      expect(emojis.moving('flip')).toMatch(/^<a:coin_flipping:\d+>$/)
      expect(emojis.moving('roll')).toMatch(/^<a:ball_rolling:\d+>$/)
      // Each picture goes up saying what it is: GIF89a and a PNG's signature in base 64.
      expect(sent.get('ball_rolling')).toMatch(/^data:image\/gif;base64,R0lGODlh/)
      expect(sent.get('red_36')).toMatch(/^data:image\/png;base64,iVBORw0KGgo/)
    })

    it('swaps a set for its new art when its version goes up, and leaves the rest', async () => {
      const sets = { ...ART, coins: { ...ART.coins, version: 2 } } as unknown as typeof ART
      const { application, deleted, created } = app([
        'coin_heads',
        'coin_tails_v3',
        'ace_of_spades',
      ])
      const emojis = new BotEmojis(sets)
      await emojis.sync(application)
      expect(deleted).toEqual(['coin_heads', 'coin_tails_v3'])
      expect(created).toContain('coin_heads_v2')
      expect(created).toContain('coin_edge_v2')
      expect(created).not.toContain('ace_of_spades')
      expect(emojis.coin('heads')).toMatch(/^<:coin_heads_v2:\d+>$/)
      expect(emojis.card('As')).toMatch(/^<:ace_of_spades:\d+>$/)
    })

    it('keeps going when Discord refuses one, and draws that one as text', async () => {
      const { application } = app(
        [],
        ['king_of_clubs', 'black_17', 'coin_flipping', 'ball_rolling'],
      )
      const emojis = new BotEmojis()
      await emojis.sync(application)
      expect(emojis.card('Kc')).toBe('`K♣`')
      expect(emojis.card('Kd')).toMatch(/^<:/)
      expect(emojis.pocket(17)).toBe('⚫ 17')
      expect(emojis.pocket(18)).toMatch(/^<:/)
      // A moving one Discord refused shows as its still picture: the coin edge on, the wheel.
      expect(emojis.moving('flip')).toMatch(/^<:coin_edge:\d+>$/)
      expect(emojis.moving('roll')).toMatch(/^<:roulette_wheel:\d+>$/)
      expect(console.error).toHaveBeenCalledTimes(4)
    })
  })
})
