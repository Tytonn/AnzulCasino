/**
 * The cards as the bot's own emojis (application emojis): 52 faces and a
 * back, drawn from the site's card art by scripts/discord/card-emojis.ts
 * into bot/assets/cards/. On start the bot uploads whichever are missing,
 * once per Discord application; an app may own 2,000. Until they are there,
 * a card shows as text, such as `A♠`.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ClientApplication } from 'discord.js'

import { type Card, DECK, rankLabel, suitOf } from '../shared/games/blackjack.ts'
import type { CardText } from './views.ts'

/** Raise it when the art changes: the bot then uploads the new set and deletes the old. */
export const CARD_ART_VERSION = 1

export const CARDS_DIR = join(import.meta.dirname, 'assets', 'cards')

/** Every picture: the 52 faces and the back. */
export const ALL_CARDS: readonly (Card | 'back')[] = [...DECK, 'back']

/** The emoji's name: c1_As, c1_Th, c1_back. */
export function emojiName(card: Card | 'back'): string {
  return `c${CARD_ART_VERSION}_${card}`
}

const SUIT_SIGNS = { s: '♠', h: '♥', d: '♦', c: '♣' } as const

/** A card as text, for when its emoji is missing. */
export function cardAsText(card: Card | 'back'): string {
  return card === 'back' ? '`??`' : `\`${rankLabel(card)}${SUIT_SIGNS[suitOf(card)]}\``
}

export class CardEmojis {
  private readonly ids = new Map<string, string>()

  /** Draws a card as its emoji, or as text until the emoji is there. */
  readonly text: CardText = (card) => {
    const name = emojiName(card)
    const id = this.ids.get(name)
    return id ? `<:${name}:${id}>` : cardAsText(card)
  }

  get ready(): number {
    return this.ids.size
  }

  /**
   * Learns the app's emojis, uploads the missing cards one at a time (Discord
   * paces the uploads), and deletes cards from older art. Logs and carries on
   * if Discord refuses one: that card shows as text.
   */
  async sync(application: ClientApplication, dir = CARDS_DIR): Promise<void> {
    const owned = await application.emojis.fetch()
    for (const emoji of owned.values()) {
      if (!emoji.name) continue
      const match = /^c(\d+)_/.exec(emoji.name)
      if (match && Number(match[1]) !== CARD_ART_VERSION) {
        await emoji.delete().catch((error: unknown) => {
          console.error(`[cards] could not delete the old emoji ${emoji.name}`, error)
        })
      } else {
        this.ids.set(emoji.name, emoji.id)
      }
    }
    let uploaded = 0
    for (const card of ALL_CARDS) {
      const name = emojiName(card)
      if (this.ids.has(name)) continue
      try {
        const attachment = await readFile(join(dir, `${card}.png`))
        const emoji = await application.emojis.create({ attachment, name })
        this.ids.set(name, emoji.id)
        uploaded++
      } catch (error) {
        console.error(`[cards] could not upload ${name}; it shows as text`, error)
      }
    }
    console.info(
      `[cards] ${this.ids.size} of ${ALL_CARDS.length} card emojis ready${uploaded ? `, ${uploaded} uploaded now` : ''}.`,
    )
  }
}
