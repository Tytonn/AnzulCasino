/**
 * The cards as the bot's own emojis: 52 faces and a back, drawn from the
 * site's card art by scripts/discord/card-emojis.ts into bot/assets/cards/
 * and uploaded with the rest of the bot's emojis (bot/emojis.ts). Until a
 * card's emoji is there, it shows as text, such as `A♠`.
 */
import { join } from 'node:path'

import { type Card, DECK, rankLabel, suitOf } from '../shared/games/blackjack.ts'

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
