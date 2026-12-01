/**
 * The cards as the bot's own emojis: 52 faces and a back, drawn from the
 * site's card art by scripts/discord/card-emojis.ts into bot/assets/cards/
 * and uploaded with the rest of the bot's emojis (bot/emojis.ts). Until a
 * card's emoji is there, it shows as text, such as `A♠`.
 */
import { join } from 'node:path'

import {
  type Card,
  DECK,
  type Rank,
  rankLabel,
  rankOf,
  type Suit,
  suitOf,
} from '../shared/games/blackjack.ts'

/** Raise it when the art changes: the bot then uploads the new set and deletes the old. */
export const CARD_ART_VERSION = 1

export const CARDS_DIR = join(import.meta.dirname, 'assets', 'cards')

/** Every picture: the 52 faces and the back. */
export const ALL_CARDS: readonly (Card | 'back')[] = [...DECK, 'back']

const RANK_WORDS: Record<Rank, string> = {
  A: 'ace',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
  T: 'ten',
  J: 'jack',
  Q: 'queen',
  K: 'king',
}

const SUIT_WORDS: Record<Suit, string> = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' }

/**
 * A card in words, for its emoji's name: what Discord shows when the card is
 * pointed at or held, and what a screen reader reads out. ace_of_spades,
 * ten_of_hearts, card_face_down.
 */
export function cardWords(card: Card | 'back'): string {
  if (card === 'back') return 'card_face_down'
  return `${RANK_WORDS[rankOf(card)]}_of_${SUIT_WORDS[suitOf(card)]}`
}

const SUIT_SIGNS = { s: '♠', h: '♥', d: '♦', c: '♣' } as const

/** A card as text, for when its emoji is missing. */
export function cardAsText(card: Card | 'back'): string {
  return card === 'back' ? '`??`' : `\`${rankLabel(card)}${SUIT_SIGNS[suitOf(card)]}\``
}
