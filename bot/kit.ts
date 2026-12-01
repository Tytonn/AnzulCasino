/**
 * What every command and button shares (bot/handlers.ts builds it once):
 * the casino, the timing log, answering a typed command in public, hints
 * that delete themselves, the bot typing while the casino is slow, and
 * answering a click within Discord's 3 seconds.
 *
 * A feature (bot/blackjack.ts, bot/economy.ts and the rest) is a function
 * from the kit to its commands and buttons. The router finds a command by
 * its word and a button by the first part of its id, and checks the
 * channel, the role and whose button it is before a feature sees anything.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import {
  type APIInteractionGuildMember,
  type ButtonInteraction,
  type GuildMember,
  type Message,
  type MessageCreateOptions,
  MessageFlags,
  type MessageReplyOptions,
  type ModalSubmitInteraction,
} from 'discord.js'

import { type Casino, CasinoError, type Member } from './casino.ts'
import { type CommandName, DEFAULT_SETTINGS, type Settings } from './commands.ts'
import type { BotConfig } from './config.ts'
import type { Emojis } from './emojis.ts'
import { PlayerBook } from './players.ts'
import type { TimingLog, Trace } from './timing.ts'
import type { Payload } from './ui.ts'

/** A click the casino has not answered by now is deferred, well inside Discord's 3 seconds. */
export const DEFER_AFTER_MS = 1500
/** How long a hint or a refusal stays before it deletes itself. .help stays three times as long. */
export const HINT_MS = 20_000
/**
 * A typed command the casino has not answered by now shows the bot typing.
 * After COLD_AFTER_SECONDS without a call, when the database may be asleep,
 * the bot shows it at once.
 */
export const TYPING_AFTER_MS = 1000
/**
 * The bot asks for news (bot/news.ts) at most this often, after a call the
 * casino answered: its database is awake then anyway.
 */
export const NEWS_EVERY_MS = 60_000
/**
 * Roulette's card goes up again under a bet when the channel has buried it
 * (bot/roulette.ts), at most this often. In a rush every bet finds it
 * buried, and each jump down is a new message, which Discord counts against
 * the channel's limit and so slows every other answer there. In between, a
 * bet edits the card where it is, a few messages up.
 */
export const REPOST_EVERY_MS = 6000

export interface Deps {
  config: BotConfig
  casino: Casino
  /** How cards, coins and roulette numbers are drawn: the bot's own emojis, or text. */
  emojis: Emojis
  timings: TimingLog
  /** The smallest bet, until the casino's settings say otherwise. */
  minBet: number
  /** Waits between a game's pictures. Tests skip the wait. */
  pause?: (ms: number) => Promise<void>
  /** How long a click waits for the casino before Discord is told to wait. */
  deferAfterMs?: number
  /** How long a hint stays. */
  hintMs?: number
  /** How long a typed command waits for the casino before the bot shows it is typing. */
  typingAfterMs?: number
  /** Timers, such as a roulette round's close. Tests run them when they choose. */
  later?: (ms: number, run: () => void) => { cancel(): void }
  /** How often the bot asks for news after a call (bot/news.ts); null never. */
  newsEveryMs?: number | null
  /** How often the bot reads the casino's settings again after a call; null never. */
  settingsEveryMs?: number | null
  /** How often roulette's card may go up again under a bet (bot/roulette.ts). Tests set 0. */
  repostEveryMs?: number
}

/** Whether a member has the role, however Discord sent the member. */
export function hasRole(
  member: GuildMember | APIInteractionGuildMember | null,
  roleId: string,
): boolean {
  if (!member) return false
  return Array.isArray(member.roles)
    ? member.roles.includes(roleId)
    : (member as GuildMember).roles.cache.has(roleId)
}

export function memberOf(member: GuildMember): Member {
  return { id: member.id, username: member.user.username, displayName: member.displayName }
}

export function clickerOf(interaction: ButtonInteraction | ModalSubmitInteraction): Member {
  const member = interaction.member
  const { user } = interaction
  let displayName = user.globalName ?? user.username
  if (member && 'displayName' in member && typeof member.displayName === 'string') {
    displayName = member.displayName
  } else if (member && 'nick' in member && member.nick) {
    displayName = member.nick
  }
  return { id: user.id, username: user.username, displayName }
}

/**
 * The casino's words as Discord reads them: its messages are written for
 * the site, so the site's Shop is the shop command here, and "reload the
 * page" has no page to reload. A wait of one second is one second, not
 * "1 seconds" as the rate limit puts it.
 */
export function forDiscord(words: string, settings: Settings = DEFAULT_SETTINGS): string {
  const shop = `${settings.prefix}${settings.words.shop[0] ?? 'shop'}`
  return words
    .replace(/ in the Shop\b/g, ` with ${shop}`)
    .replace(/ Reload the (?:chat|page) and try again\./g, '')
    .replace(
      / Reload the page, and if it keeps happening, ask the admin\./g,
      ' If it keeps happening, ask the admin.',
    )
    .replace(/\b1 seconds\b/g, '1 second')
}

/** What the casino said no to, or why it did not answer, in words for the channel. */
export function refusalText(error: CasinoError, settings: Settings = DEFAULT_SETTINGS): string {
  if (error.refusal) return forDiscord(error.message, settings)
  if (error.status === 401 || error.status === 403) {
    console.error(`[casino] ${error.code}: ${error.message}`)
    return 'The casino turned the bot away. Tyton can check the bot’s log.'
  }
  console.error(`[casino] ${error.code}: ${error.message}`, error.extra)
  return 'The casino did not answer. Try again in a moment.'
}

/** The casino's code for the timing log. */
export function codeOf(error: CasinoError): string {
  return /^[a-z_]{1,40}$/.test(error.code) ? error.code : 'casino_error'
}

/** Where a game's pictures go: a reply to a typed command, or the message a button is on. */
export interface Surface {
  /** Shows the first picture; returns Discord's timestamp on it. */
  first(payload: Payload): Promise<number>
  /** Shows a later picture on the same message; returns its timestamp. */
  next(payload: Payload): Promise<number>
}

export function replySurface(send: (payload: Payload) => Promise<Message>): Surface & {
  /** The message the pictures went on, once the first is up. */
  readonly message: Message | null
} {
  let sent: Message | null = null
  return {
    get message() {
      return sent
    },
    async first(payload) {
      sent = await send(payload)
      return sent.createdTimestamp
    },
    async next(payload) {
      if (!sent) throw new Error('No reply to edit yet')
      const edited = await sent.edit(payload)
      return edited.editedTimestamp ?? Date.now()
    },
  }
}

/** The answer to a click, deferred only when the casino is slow. */
export class Click {
  readonly interaction: ButtonInteraction
  private deferring: Promise<unknown> | null = null
  private readonly timer: ReturnType<typeof setTimeout>

  constructor(interaction: ButtonInteraction, trace: Trace, deferAfterMs: number) {
    this.interaction = interaction
    this.timer = setTimeout(() => {
      trace.deferred = true
      this.deferring = interaction.deferUpdate().catch((error: unknown) => {
        console.error('[discord] could not defer a click', error)
      })
    }, deferAfterMs)
  }

  /** Stops the timer that would tell Discord to wait. */
  stopTimer() {
    clearTimeout(this.timer)
  }

  /** Shows the new picture on the message the button is on. */
  async show(payload: Payload): Promise<number> {
    this.stopTimer()
    if (this.deferring) {
      await this.deferring
      const edited = await this.interaction.editReply(payload)
      return edited.editedTimestamp ?? Date.now()
    }
    const answer = await this.interaction.update({ ...payload, withResponse: true })
    return answer.resource?.message?.editedTimestamp ?? Date.now()
  }

  async edit(payload: Payload): Promise<number> {
    const edited = await this.interaction.editReply(payload)
    return edited.editedTimestamp ?? Date.now()
  }

  /** Tells only the member who clicked, and leaves the message as it was. */
  async notice(content: string): Promise<number> {
    this.stopTimer()
    if (this.deferring) await this.deferring
    if (this.interaction.deferred || this.interaction.replied) {
      const sent = await this.interaction.followUp({ content, flags: MessageFlags.Ephemeral })
      return sent.createdTimestamp
    }
    const answer = await this.interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      withResponse: true,
    })
    return answer.resource?.message?.createdTimestamp ?? Date.now()
  }

  /** Posts a new message for everyone under the one the button is on, and leaves that one as it was. */
  async post(payload: Payload | MessageReplyOptions): Promise<Message> {
    this.stopTimer()
    if (this.deferring) await this.deferring
    if (!this.interaction.deferred && !this.interaction.replied) {
      await this.interaction.deferUpdate()
    }
    return this.interaction.followUp(payload as Parameters<ButtonInteraction['followUp']>[0])
  }

  /** Acknowledges the click and changes nothing. */
  async ignore(): Promise<void> {
    this.stopTimer()
    if (this.deferring) await this.deferring
    else if (!this.interaction.deferred && !this.interaction.replied) {
      await this.interaction.deferUpdate()
    }
  }

  surface(): Surface {
    return { first: (payload) => this.show(payload), next: (payload) => this.edit(payload) }
  }
}

/** A new message after a click: a message of its own under the one the button is on. */
export function followUpSurface(interaction: ButtonInteraction): Surface {
  let sent: Message | null = null
  return {
    async first(payload) {
      sent = await interaction.followUp(payload)
      return sent.createdTimestamp
    },
    async next(payload) {
      if (!sent) throw new Error('No message to edit yet')
      const edited = await interaction.editReply({ ...payload, message: sent })
      return edited.editedTimestamp ?? Date.now()
    },
  }
}

/** A typed command, as a feature receives it. */
export interface CommandCall {
  message: Message
  member: Member
  /** Everything typed after the command's word, trimmed. */
  args: string
  /** How the member called it, with the prefix: ".bj". */
  called: string
  /** The command's timing, named after it. */
  trace: Trace
}

/** A button press, as a feature receives it, after the router checked whose it is. */
export interface ButtonCall {
  interaction: ButtonInteraction
  clicker: Member
  /** The button's id split at its colons, its feature's name first: ['bj', 'hit', ...]. */
  parts: string[]
  /** The click's timing, named by the feature. */
  trace: (name: string) => Trace
}

/** A form the member filled in and sent, from a button's modal. */
export interface ModalCall {
  interaction: ModalSubmitInteraction
  clicker: Member
  /** The form's id split at its colons, its feature's name first. */
  parts: string[]
  trace: (name: string) => Trace
}

export interface ModalHandler {
  run(call: ModalCall): Promise<void>
}

export interface ButtonHandler {
  /** The member a button belongs to, from its id; null when anyone with the role may press it. */
  ownerOf?(parts: string[]): string | null
  /** What a member who presses someone else's button is told, only them. */
  notYours?(ownerId: string): string
  /**
   * Lets go of a second press by the same member on the same message while
   * the first is still being answered, so a double click buys, steals or
   * grabs once.
   */
  oneAtATime?: boolean
  run(call: ButtonCall): Promise<void>
}

/** Where the bot posts something new: the channel it plays in. */
export interface PostChannel {
  send(options: MessageCreateOptions): Promise<Message>
}

export interface Feature {
  commands?: Partial<Record<CommandName, (call: CommandCall) => Promise<void>>>
  /** Buttons by the first part of their id, such as `bj` for bj:hit:12:0:<owner>. */
  buttons?: Record<string, ButtonHandler>
  /** Forms by the first part of their id. */
  modals?: Record<string, ModalHandler>
  /** Every message in the channel, from anyone, the bot's own included. */
  seen?(message: Message): void
  /**
   * After every command or click the casino answered, while its database is
   * awake: news that rides on a call costs nothing then.
   */
  afterCall?(channel: PostChannel, member: Member): void
}

/** Services the router gives every feature. */
export interface Kit {
  config: BotConfig
  casino: Casino
  emojis: Emojis
  timings: TimingLog
  /** The casino's players, kept a little while for their names. */
  players: PlayerBook
  pause(ms: number): Promise<void>
  later(ms: number, run: () => void): { cancel(): void }
  deferAfterMs: number
  hintMs: number
  typingAfterMs: number
  /** How often to ask for news after a call; null never. */
  newsEveryMs: number | null
  /** How often roulette's card may go up again under a bet. */
  repostEveryMs: number
  /** The casino's command words and settings as the bot last heard them. */
  settings(): Settings
  /** Answers a typed command in public, for good. Typing stops first: a reply ends the wait. */
  reply(message: Message, options: MessageReplyOptions): Promise<Message>
  /** A hint or a refusal in public, gone after a while. Never deletes the member's message. */
  hint(message: Message, content: string, ms?: number): Promise<number>
  /** Shows the bot typing in the channel if the casino is slow to answer. */
  typeIfSlow(id: string, channel: { sendTyping(): Promise<unknown> } | null, afterMs?: number): void
  stopTyping(id: string): void
  /**
   * The usual command: asks the casino, answers in public with what it
   * shows, and logs the timing. A refusal answers as a hint, in the
   * casino's words or the feature's own (`refused`).
   */
  answer(
    call: CommandCall,
    ask: () => Promise<MessageReplyOptions>,
    refused?: (error: CasinoError) => string | null,
  ): Promise<void>
}

export function createKit(deps: Deps, settings: () => Settings = () => DEFAULT_SETTINGS): Kit {
  const pause = deps.pause ?? ((ms: number) => sleep(ms))
  const hintMs = deps.hintMs ?? HINT_MS
  const typingAfterMs = deps.typingAfterMs ?? TYPING_AFTER_MS
  /**
   * Waits on the casino that will end in a new post, by the id of the
   * message or click that asked: the timer that shows the bot typing.
   */
  const typing = new Map<string, ReturnType<typeof setTimeout>>()

  const later =
    deps.later ??
    ((ms: number, run: () => void) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    })

  function typeIfSlow(
    id: string,
    channel: { sendTyping(): Promise<unknown> } | null,
    afterMs = typingAfterMs,
  ) {
    const timer = setTimeout(() => {
      typing.delete(id)
      channel?.sendTyping().catch(() => undefined)
    }, afterMs)
    typing.set(id, timer)
  }

  function stopTyping(id: string) {
    clearTimeout(typing.get(id))
    typing.delete(id)
  }

  function reply(message: Message, options: MessageReplyOptions): Promise<Message> {
    stopTyping(message.id)
    return message.reply({ ...options, failIfNotExists: false })
  }

  async function hint(message: Message, content: string, ms = hintMs): Promise<number> {
    try {
      const sent = await reply(message, { content })
      setTimeout(() => void sent.delete().catch(() => undefined), ms).unref()
      return sent.createdTimestamp
    } catch (error) {
      console.error('[discord] could not send a hint', error)
      return Date.now()
    }
  }

  async function answer(
    call: CommandCall,
    ask: () => Promise<MessageReplyOptions>,
    refused?: (error: CasinoError) => string | null,
  ): Promise<void> {
    const { trace, message } = call
    try {
      const shown = await ask()
      const sent = await reply(message, shown)
      deps.timings.add(trace.sample(sent.createdTimestamp))
    } catch (error) {
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      const words = refused?.(error) ?? refusalText(error, settings())
      deps.timings.add(trace.sample(await hint(message, words)))
    }
  }

  return {
    config: deps.config,
    casino: deps.casino,
    emojis: deps.emojis,
    timings: deps.timings,
    players: new PlayerBook(deps.casino),
    pause,
    later,
    deferAfterMs: deps.deferAfterMs ?? DEFER_AFTER_MS,
    hintMs,
    typingAfterMs,
    newsEveryMs: deps.newsEveryMs === undefined ? NEWS_EVERY_MS : deps.newsEveryMs,
    repostEveryMs: deps.repostEveryMs ?? REPOST_EVERY_MS,
    settings,
    reply,
    hint,
    typeIfSlow,
    stopTyping,
    answer,
  }
}
