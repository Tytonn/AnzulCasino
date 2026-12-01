/**
 * The bot's building blocks for Discord's Components V2: a container with a
 * colored bar, text, dividers and buttons, and the small text helpers every
 * view shares. Pure functions, so the unit tests read what they build.
 *
 * Names are escaped, so a name like **x** stays a name, and the client sends
 * every message without mentions (bot/main.ts): a <@id> shows as the
 * member's name and pings nobody.
 */
import {
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
  type APIComponentInContainer,
  type APIContainerComponent,
  type APIMessageComponentEmoji,
  ButtonStyle,
  ComponentType,
  escapeMarkdown,
  MessageFlags,
  SeparatorSpacingSize,
} from 'discord.js'

import { formatChips } from '../shared/chips.ts'
import { isTier, type Tier, TIER_LABELS } from '../shared/tiers.ts'

/**
 * The site's colors (src/theme/midnight.css): the accent while a game plays,
 * gold for a win, red for a loss, muted for neither, and the info blue.
 */
export const ACCENT = {
  play: 0x7c6cff,
  win: 0xf5c542,
  loss: 0xff5263,
  even: 0xa0a8b8,
  info: 0x4f8dff,
} as const

/**
 * Each part of the casino's mark, the same on its card, in its hints and in
 * .help, after the site's icons where it has one (src/features/economy/
 * icons.tsx): a briefcase for work, lips for the hustle, a bag of chips for
 * a drop. A result card leads with its mark ("💼 Tyton parked cars…"), and
 * a card with a heading puts it there ("### 🛒 Shop · Tyton"). The games'
 * marks are the bot's own pictures (Emojis.mark).
 */
export const ICONS = {
  casino: '🎰',
  welcome: '👋',
  howToPlay: '📖',
  work: '💼',
  hustle: '💋',
  crime: '🚨',
  collect: '💵',
  streak: '🔥',
  bigWin: '🎉',
  bigLoss: '💸',
  deposit: '🔒',
  withdraw: '🔓',
  rob: '🦹',
  caught: '🚓',
  shield: '🛡️',
  extraAttempt: '🎯',
  rank: '⭐',
  topRank: '👑',
  shop: '🛒',
  balance: '👛',
  leaderboard: '🏆',
  drop: '💰',
  news: '📣',
} as const

/** Each rank's color on the site (src/theme/midnight.css, --tier-*). */
export const TIER_COLORS: Record<Tier, number> = {
  base: 0xe9ecf3,
  bronze: 0xdc9461,
  silver: 0xc9d2df,
  gold: 0xeaa93c,
  platinum: 0x8fe5dc,
  diamond: 0x7ec9ff,
  crown: 0xff7fd1,
}

/** A message the bot sends or edits: one container, flagged as Components V2. */
export interface Payload {
  flags: MessageFlags.IsComponentsV2
  components: APIContainerComponent[]
}

/** A name as Discord shows it, with nothing in it read as Markdown. */
export function plainName(name: string): string {
  return escapeMarkdown(name, {
    bulletedList: true,
    heading: true,
    maskedLink: true,
    numberedList: true,
  })
    .replace(/[<>@]/g, (c) => `\\${c}`)
    .replace(/^-#/, '\\-#')
}

/** 1st, 2nd, 3rd, 11th. */
export function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`
}

/** A time Discord counts down live in every reader's own time zone: "in 4 minutes". */
export function relativeTime(iso: string): string {
  return `<t:${Math.ceil(Date.parse(iso) / 1000)}:R>`
}

/** A time Discord shows in every reader's own time zone: "4:00 AM". */
export function clockTime(iso: string): string {
  return `<t:${Math.floor(Date.parse(iso) / 1000)}:t>`
}

/** A signed amount: "+48", "−30", "0". The minus is a real one, as on the site. */
export function signed(amount: number): string {
  if (amount > 0) return `+${formatChips(amount)}`
  if (amount < 0) return `−${formatChips(-amount)}`
  return '0'
}

/** A rank's name, as the site says it: "Gold". */
export function tierName(tier: string): string {
  return isTier(tier) ? TIER_LABELS[tier] : tier
}

export function text(content: string): APIComponentInContainer {
  return { type: ComponentType.TextDisplay, content }
}

export const divider: APIComponentInContainer = {
  type: ComponentType.Separator,
  divider: true,
  spacing: SeparatorSpacingSize.Small,
}

/** Space without a line, between two parts that belong together. */
export const gap: APIComponentInContainer = {
  type: ComponentType.Separator,
  divider: false,
  spacing: SeparatorSpacingSize.Small,
}

export function container(accent: number, components: APIComponentInContainer[]): Payload {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [{ type: ComponentType.Container, accent_color: accent, components }],
  }
}

export interface ButtonSpec {
  id: string
  label: string
  style?: ButtonStyle.Primary | ButtonStyle.Secondary | ButtonStyle.Success | ButtonStyle.Danger
  emoji?: string
  disabled?: boolean
}

/** Discord's longest button label. */
export const LABEL_MOST = 80

/** Text cut to fit, with an ellipsis, never splitting an emoji in two. */
export function clip(content: string, most: number): string {
  if (content.length <= most) return content
  let kept = ''
  for (const char of content) {
    if (kept.length + char.length > most - 1) break
    kept += char
  }
  return `${kept}…`
}

/** A button. Its emoji is a plain one, such as 🪙. A label too long for Discord is cut. */
export function button(spec: ButtonSpec): APIButtonComponentWithCustomId {
  const emoji: APIMessageComponentEmoji | undefined = spec.emoji ? { name: spec.emoji } : undefined
  return {
    type: ComponentType.Button,
    style: spec.style ?? ButtonStyle.Secondary,
    label: clip(spec.label, LABEL_MOST),
    custom_id: spec.id,
    ...(emoji ? { emoji } : {}),
    ...(spec.disabled ? { disabled: true } : {}),
  }
}

/** A row of up to five buttons. */
export function row(
  buttons: APIButtonComponentWithCustomId[],
): APIActionRowComponent<APIButtonComponentWithCustomId> {
  return { type: ComponentType.ActionRow, components: buttons }
}

/** Buttons in rows of up to five, at most five rows. */
export function rows(
  buttons: APIButtonComponentWithCustomId[],
): APIActionRowComponent<APIButtonComponentWithCustomId>[] {
  const out: APIActionRowComponent<APIButtonComponentWithCustomId>[] = []
  for (let i = 0; i < buttons.length && out.length < 5; i += 5)
    out.push(row(buttons.slice(i, i + 5)))
  return out
}

/** The same message with its buttons taken off, such as an old hand once Deal again is pressed. */
export function withoutButtons(components: readonly APIContainerComponent[]): Payload {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: components.map((c) => ({
      ...c,
      components: c.components.filter((part) => part.type !== ComponentType.ActionRow),
    })),
  }
}

/** A short notice in a container of its own, such as a refusal on a card. */
export function notice(content: string, accent: number = ACCENT.even): Payload {
  return container(accent, [text(content)])
}
