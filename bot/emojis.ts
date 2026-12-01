/**
 * The bot's own emojis (application emojis): the cards, the coin, the
 * roulette numbers and the wheel, drawn from the site's art by
 * scripts/discord/ into bot/assets/, and two that move: the coin turning
 * over in the air and the ball running round the wheel. On start the bot
 * uploads whichever are missing, once per Discord application; an app may
 * own 2,000. Until one is there, it shows as text: `A♠`, 👑, 🔴 17, 🎡. A
 * moving one shows as its still picture until then.
 *
 * Each set has a letter and an art version in its emojis' names (c1_As,
 * k1_heads, r1_17, w1_wheel, m1_flip). Raise a set's version when its art
 * changes: the bot then uploads the new pictures and deletes the old.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ClientApplication } from 'discord.js'

import type { Card } from '../shared/games/blackjack.ts'
import type { Side } from '../shared/games/coinflip.ts'
import { pocketColor, POCKETS } from '../shared/games/roulette.ts'
import { ALL_CARDS, CARD_ART_VERSION, CARDS_DIR, cardAsText } from './cards.ts'

/** A coin as the bot draws it: a face, or seen edge on while it spins. */
export type CoinFace = Side | 'edge'

/** The two that move: the coin turning over in the air, and the ball running round the wheel. */
export type Motion = 'flip' | 'roll'

/** A game's mark in its card's heading: roulette's wheel. */
export type Mark = 'wheel'

export interface Emojis {
  card(card: Card | 'back'): string
  coin(face: CoinFace): string
  /** A roulette number on its color: 0 to 36. */
  pocket(n: number): string
  /** The coin in the air or the ball rolling, moving where Discord plays animated emojis. */
  moving(motion: Motion): string
  /** A game's mark, for its heading. */
  mark(mark: Mark): string
}

const ASSETS = join(import.meta.dirname, 'assets')

/** A set of pictures that upload together. */
interface ArtSet<K extends string> {
  letter: string
  version: number
  dir: string
  keys: readonly K[]
  /** Looping GIFs rather than PNGs. */
  animated?: boolean
}

export const COIN_ART_VERSION = 1
export const POCKET_ART_VERSION = 1
export const MARK_ART_VERSION = 1
export const MOTION_ART_VERSION = 1

export const COIN_FACES: readonly CoinFace[] = ['heads', 'tails', 'edge']
export const ALL_POCKETS: readonly string[] = Array.from({ length: POCKETS }, (_, n) => String(n))
export const MARKS: readonly Mark[] = ['wheel']
export const MOTIONS: readonly Motion[] = ['flip', 'roll']

export const ART = {
  cards: { letter: 'c', version: CARD_ART_VERSION, dir: CARDS_DIR, keys: ALL_CARDS },
  coins: { letter: 'k', version: COIN_ART_VERSION, dir: join(ASSETS, 'coins'), keys: COIN_FACES },
  pockets: {
    letter: 'r',
    version: POCKET_ART_VERSION,
    dir: join(ASSETS, 'pockets'),
    keys: ALL_POCKETS,
  },
  marks: { letter: 'w', version: MARK_ART_VERSION, dir: join(ASSETS, 'marks'), keys: MARKS },
  motion: {
    letter: 'm',
    version: MOTION_ART_VERSION,
    dir: join(ASSETS, 'motion'),
    keys: MOTIONS,
    animated: true,
  },
} as const satisfies Record<string, ArtSet<string>>

type Sets = typeof ART

/** An emoji's name: c1_As, k1_heads, r1_17. Discord takes 2 to 32 letters, digits and underscores. */
export function artName(set: ArtSet<string>, key: string): string {
  return `${set.letter}${set.version}_${key}`
}

/** A picture's file in its set's folder. */
export function artFile(set: ArtSet<string>, key: string): string {
  return join(set.dir, `${key}.${set.animated ? 'gif' : 'png'}`)
}

const COIN_TEXT: Record<CoinFace, string> = { heads: '👑', tails: '⭐', edge: '🪙' }
const POCKET_DOTS = { red: '🔴', black: '⚫', green: '🟢' } as const

/** The coin as text, for when its emoji is missing: a crown for heads, a star for tails. */
export function coinAsText(face: CoinFace): string {
  return COIN_TEXT[face]
}

/** A roulette number as text: 🔴 17. */
export function pocketAsText(n: number): string {
  return `${POCKET_DOTS[pocketColor(n)]} ${n}`
}

/** The wheel as text: a fairground wheel is the nearest emoji. */
const MARK_TEXT: Record<Mark, string> = { wheel: '🎡' }

/** A game's mark as text. */
export function markAsText(mark: Mark): string {
  return MARK_TEXT[mark]
}

/** The coin up as text, and the ball as the wheel. */
const MOTION_TEXT: Record<Motion, string> = { flip: COIN_TEXT.edge, roll: MARK_TEXT.wheel }

/** The coin in the air or the ball rolling, as text. */
export function motionAsText(motion: Motion): string {
  return MOTION_TEXT[motion]
}

/** Everything as text: the tests, and the bot until its emojis are uploaded. */
export const textEmojis: Emojis = {
  card: cardAsText,
  coin: coinAsText,
  pocket: pocketAsText,
  moving: motionAsText,
  mark: markAsText,
}

export class BotEmojis implements Emojis {
  private readonly ids = new Map<string, string>()
  private readonly sets: Sets

  constructor(sets: Sets = ART) {
    this.sets = sets
  }

  private drawn(set: ArtSet<string>, key: string): string | null {
    const name = artName(set, key)
    const id = this.ids.get(name)
    if (!id) return null
    // An animated emoji written without its `a` shows its first frame, standing still.
    return set.animated ? `<a:${name}:${id}>` : `<:${name}:${id}>`
  }

  readonly card = (card: Card | 'back'): string =>
    this.drawn(this.sets.cards, card) ?? cardAsText(card)

  readonly coin = (face: CoinFace): string => this.drawn(this.sets.coins, face) ?? coinAsText(face)

  readonly pocket = (n: number): string =>
    this.drawn(this.sets.pockets, String(n)) ?? pocketAsText(n)

  /** The moving picture, or the still one if it is missing: the coin edge on, or the wheel. */
  readonly moving = (motion: Motion): string =>
    this.drawn(this.sets.motion, motion) ??
    (motion === 'flip' ? this.coin('edge') : this.mark('wheel'))

  readonly mark = (mark: Mark): string => this.drawn(this.sets.marks, mark) ?? markAsText(mark)

  /** How many of the bot's emojis are ready. */
  get ready(): number {
    return this.ids.size
  }

  /**
   * Learns the app's emojis, uploads the missing ones one at a time (Discord
   * paces the uploads), and deletes those of older art. Logs and carries on
   * if Discord refuses one, or its picture is missing: that one shows as text.
   */
  async sync(application: ClientApplication): Promise<void> {
    const sets = Object.values(this.sets) as ArtSet<string>[]
    const owned = await application.emojis.fetch()
    for (const emoji of owned.values()) {
      if (!emoji.name) continue
      const match = /^([a-z])(\d+)_/.exec(emoji.name)
      const set = match && sets.find((s) => s.letter === match[1])
      if (set && Number(match[2]) !== set.version) {
        await emoji.delete().catch((error: unknown) => {
          console.error(`[emojis] could not delete the old emoji ${emoji.name}`, error)
        })
      } else {
        this.ids.set(emoji.name, emoji.id)
      }
    }
    const total = sets.reduce((sum, set) => sum + set.keys.length, 0)
    const missing = sets.flatMap((set) =>
      set.keys.filter((key) => !this.ids.has(artName(set, key))).map((key) => ({ set, key })),
    )
    if (missing.length > 0) console.info(`[emojis] uploading ${missing.length} emojis…`)
    let uploaded = 0
    for (const { set, key } of missing) {
      const name = artName(set, key)
      try {
        const picture = await readFile(artFile(set, key))
        // A data URL that says what the picture is, so Discord keeps a GIF moving.
        const attachment = `data:image/${set.animated ? 'gif' : 'png'};base64,${picture.toString('base64')}`
        const emoji = await application.emojis.create({ attachment, name })
        this.ids.set(name, emoji.id)
        uploaded++
      } catch (error) {
        console.error(`[emojis] could not upload ${name}; it shows as text`, error)
      }
    }
    const ready = sets.reduce(
      (sum, set) => sum + set.keys.filter((key) => this.ids.has(artName(set, key))).length,
      0,
    )
    console.info(
      `[emojis] ${ready} of ${total} emojis ready${uploaded ? `, ${uploaded} uploaded now` : ''}.`,
    )
  }
}
