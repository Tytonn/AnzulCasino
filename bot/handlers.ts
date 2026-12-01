/**
 * What the bot does with a message or a button click in its channel.
 *
 * - Only the one channel, and only members with the one role; everyone else
 *   is ignored (Tyton, Dec 1, 2026). A button pressed by someone without the
 *   role is acknowledged and nothing happens.
 * - Typed commands stay: the bot never deletes a member's message and never
 *   needs Manage Messages. .bj, .work and .bal answer in public and stay.
 *   Hints and refusals answer in public and delete themselves after a while;
 *   a refused button click answers only the member who pressed it.
 * - A hand plays on its message: each button edits it. A finished hand turns
 *   the dealer's cards one picture at a time (bot/views.ts, framesFor), and
 *   Deal again posts the next hand as a new message under it.
 * - A click is answered within Discord's 3 seconds: straight away with the
 *   new table when the casino answers in time, else Discord is told to wait
 *   and the table follows. A typed command the casino is slow to answer (a
 *   database waking up) shows the bot typing until its reply is in.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import {
  type APIContainerComponent,
  type APIInteractionGuildMember,
  type ButtonInteraction,
  ComponentType,
  type GuildMember,
  type Interaction,
  type Message,
  MessageFlags,
  type MessageReplyOptions,
  type Typing,
} from 'discord.js'

import { COLD_AFTER_SECONDS, type DiscordBalance } from '../shared/features/discord.ts'
import type { IncomeResponse } from '../shared/features/economy.ts'
import type { BlackjackDetail, Move } from '../shared/games/blackjack.ts'
import type { PlayResult, RoomState } from '../shared/rounds.ts'
import { type Casino, CasinoError, type Member } from './casino.ts'
import { parseCommand, PREFIX } from './commands.ts'
import type { BotConfig } from './config.ts'
import { type TimingLog, Trace } from './timing.ts'
import {
  type ButtonAction,
  balanceView,
  type CardText,
  framesFor,
  helpText,
  parseButtonId,
  type Payload,
  relativeTime,
  tableView,
  withoutButtons,
  workView,
} from './views.ts'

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
 * A member with the role who starts typing after this long without a call
 * gets the casino's function started (Casino.warm), at most once a minute.
 */
export const WARM_AFTER_SECONDS = 60
/**
 * Between games the bot keeps the casino's function from going cold: Netlify
 * lets a quiet function go after about a quarter of an hour, and starting it
 * again costs about 1.3 s, which a click has no typing to hide. Every
 * KEEP_WARM_EVERY_MS (bot/main.ts) from a few quiet minutes after the last
 * call until KEEP_WARM_FOR_SECONDS after it, the bot asks for the warm-up
 * path, which never wakes the database.
 */
export const KEEP_WARM_EVERY_MS = 5 * 60_000
export const KEEP_WARM_FOR_SECONDS = 60 * 60

export interface Deps {
  config: BotConfig
  casino: Casino
  cards: CardText
  timings: TimingLog
  /** The smallest bet, for whether Deal again can be pressed. */
  minBet: number
  /** Waits between a hand's pictures. Tests skip the wait. */
  pause?: (ms: number) => Promise<void>
  /** How long a click waits for the casino before Discord is told to wait. */
  deferAfterMs?: number
  /** How long a hint stays. */
  hintMs?: number
  /** How long a typed command waits for the casino before the bot shows it is typing. */
  typingAfterMs?: number
}

type Play = PlayResult<BlackjackDetail>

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

function memberOf(member: GuildMember): Member {
  return { id: member.id, username: member.user.username, displayName: member.displayName }
}

function clickerOf(interaction: ButtonInteraction): Member {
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

/** What the casino said no to, or why it did not answer, in words for the channel. */
function refusalText(error: CasinoError): string {
  if (error.refusal) return error.message
  if (error.status === 401 || error.status === 403) {
    console.error(`[casino] ${error.code}: ${error.message}`)
    return 'The casino turned the bot away. Tyton can check the bot’s log.'
  }
  console.error(`[casino] ${error.code}: ${error.message}`, error.extra)
  return 'The casino did not answer. Try again in a moment.'
}

/** The casino's code for the timing log. */
function codeOf(error: CasinoError): string {
  return /^[a-z_]{1,40}$/.test(error.code) ? error.code : 'casino_error'
}

/** Where a hand's pictures go: a reply to a typed command, or the message a button is on. */
interface Surface {
  /** Shows the first picture; returns Discord's timestamp on it. */
  first(payload: Payload): Promise<number>
  /** Shows a later picture on the same message; returns its timestamp. */
  next(payload: Payload): Promise<number>
}

function replySurface(send: (payload: Payload) => Promise<Message>): Surface {
  let sent: Message | null = null
  return {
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
class Click {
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

  /** Shows the new table on the message the button is on. */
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

  /** Acknowledges the click and changes nothing. */
  async ignore(): Promise<void> {
    this.stopTimer()
    if (this.deferring) await this.deferring
    else await this.interaction.deferUpdate()
  }

  surface(): Surface {
    return { first: (payload) => this.show(payload), next: (payload) => this.edit(payload) }
  }
}

/** The new hand after Deal again: a message of its own under the old one. */
function followUpSurface(interaction: ButtonInteraction): Surface {
  let sent: Message | null = null
  return {
    async first(payload) {
      sent = await interaction.followUp(payload)
      return sent.createdTimestamp
    },
    async next(payload) {
      if (!sent) throw new Error('No hand to edit yet')
      const edited = await interaction.editReply({ ...payload, message: sent })
      return edited.editedTimestamp ?? Date.now()
    },
  }
}

export function createHandlers(deps: Deps) {
  const { config, casino, timings } = deps
  const pause = deps.pause ?? ((ms: number) => sleep(ms))
  const deferAfterMs = deps.deferAfterMs ?? DEFER_AFTER_MS
  const hintMs = deps.hintMs ?? HINT_MS
  const typingAfterMs = deps.typingAfterMs ?? TYPING_AFTER_MS
  /** Rounds with a click on its way, so a double click plays one move. */
  const busy = new Set<number>()
  /** Members whose Deal again is on its way, so a double click deals one hand. */
  const dealing = new Set<string>()
  /**
   * Waits on the casino that will end in a new post, by the id of the
   * message or click that asked: the timer that shows the bot typing.
   */
  const typing = new Map<string, ReturnType<typeof setTimeout>>()

  /** Shows the bot typing in the channel if the casino is slow to answer. */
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

  /** Answers a typed command. Typing stops first: a reply in the channel ends the wait. */
  function reply(message: Message, options: MessageReplyOptions): Promise<Message> {
    stopTyping(message.id)
    return message.reply({ ...options, failIfNotExists: false })
  }

  /**
   * Plays out a hand's pictures on a surface, then logs the timing. `again`
   * shows a hand as it stands now, in one picture, with nothing replayed.
   */
  async function showHand(
    surface: Surface,
    play: Play,
    owner: Member,
    move: Move | 'deal',
    trace: Trace,
    options: { note?: string; again?: boolean } = {},
  ): Promise<void> {
    const { note } = options
    const all = framesFor(play.round, move)
    const frames = options.again ? all.slice(-1) : all
    let answeredAt = 0
    let lastAt: number | null = null
    // A picture is due its pause after the one before it was sent, so the
    // time Discord takes to show one comes out of the pause, not on top of it.
    let dueAt = 0
    for (const [index, frame] of frames.entries()) {
      if (index > 0) await pause(Math.max(0, dueAt - Date.now()))
      const sentAt = Date.now()
      const payload = tableView({
        round: play.round,
        balance: play.wallet.balance,
        name: owner.displayName,
        ownerId: owner.id,
        cards: deps.cards,
        minBet: deps.minBet,
        frame,
        move,
        note: index === 0 || frame.final ? note : undefined,
      })
      if (index === 0) answeredAt = await surface.first(payload)
      else lastAt = await surface.next(payload)
      dueAt = sentAt + frame.pauseMs
    }
    timings.add(trace.sample(answeredAt, lastAt))
  }

  /** A hint or a refusal in public, gone after a while. Never deletes the member's message. */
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

  /**
   * One of the member's hands as the table has it now, with their balance:
   * the open one, or a given one that ended in the last few minutes (the
   * room lists both). Null when the table has neither.
   */
  async function findHand(
    member: Member,
    trace: Trace,
    which: (round: Play['round']) => boolean,
  ): Promise<Play | null> {
    const [mine, room] = await Promise.all([
      casino.call<DiscordBalance>('GET', '/api/discord/balance', { member, sink: trace }),
      casino.call<RoomState<BlackjackDetail>>('GET', '/api/blackjack/room', {
        member,
        sink: trace,
      }),
    ])
    const round = room.rounds.find((r) => r.userId === mine.userId && which(r))
    return round
      ? {
          round,
          wallet: { seasonId: 0, balance: mine.balance, vault: mine.vault, version: 0 },
        }
      : null
  }

  /**
   * The member already has a hand going (maybe from the site, or a message
   * scrolled away): posts it again with its buttons. A hand left idle past
   * the casino's limit has stood by now, and then the new one is dealt.
   */
  function openHand(member: Member, trace: Trace): Promise<Play | null> {
    return findHand(member, trace, (round) => round.status === 'open')
  }

  async function deal(surface: Surface, member: Member, bet: string, key: string, trace: Trace) {
    const call = () =>
      casino.call<Play>('POST', '/api/blackjack/deal', {
        member,
        body: { bet },
        key,
        sink: trace,
      })
    try {
      await showHand(surface, await call(), member, 'deal', trace)
    } catch (error) {
      if (!(error instanceof CasinoError && error.code === 'round_open')) throw error
      const open = await openHand(member, trace)
      if (open) {
        trace.outcome = 'round_open'
        await showHand(surface, open, member, 'deal', trace, {
          note: 'You still have this hand going.',
          again: true,
        })
      } else {
        await showHand(surface, await call(), member, 'deal', trace)
      }
    }
  }

  async function blackjackCommand(message: Message, member: Member, args: string) {
    if (!args) {
      await hint(
        message,
        `Type a bet after ${PREFIX}bj, like ${PREFIX}bj 100, ${PREFIX}bj half or ${PREFIX}bj all.`,
      )
      return
    }
    const trace = new Trace('command', 'bj', message.id)
    try {
      const surface = replySurface((payload) => reply(message, payload))
      await deal(surface, member, args, `dc-${message.id}`, trace)
    } catch (error) {
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      timings.add(trace.sample(await hint(message, refusalText(error))))
    }
  }

  async function workCommand(message: Message, member: Member) {
    const trace = new Trace('command', 'work', message.id)
    try {
      const done = await casino.call<IncomeResponse>('POST', '/api/economy/work', {
        member,
        body: {},
        key: `dc-${message.id}`,
        sink: trace,
      })
      const sent = await reply(
        message,
        workView(done.result, done.wallet.balance, member.displayName),
      )
      timings.add(trace.sample(sent.createdTimestamp))
    } catch (error) {
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      const readyAt = error.extra.readyAt
      const words =
        error.code === 'cooldown' && typeof readyAt === 'string'
          ? `Work is ready again ${relativeTime(readyAt)}.`
          : refusalText(error)
      timings.add(trace.sample(await hint(message, words)))
    }
  }

  async function balanceCommand(message: Message, member: Member) {
    const trace = new Trace('command', 'bal', message.id)
    try {
      const view = await casino.call<DiscordBalance>('GET', '/api/discord/balance', {
        member,
        sink: trace,
      })
      const sent = await reply(message, balanceView(view))
      timings.add(trace.sample(sent.createdTimestamp))
    } catch (error) {
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      timings.add(trace.sample(await hint(message, refusalText(error))))
    }
  }

  async function onMessage(message: Message): Promise<void> {
    if (message.author.bot || message.channelId !== config.channelId || !message.inGuild()) return
    const parsed = parseCommand(message.content)
    if (parsed.kind === 'ignore') return
    const guildMember =
      message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null))
    if (!guildMember || !hasRole(guildMember, config.roleId)) return
    if (parsed.kind === 'unknown') {
      await hint(message, `There is no ${PREFIX}${parsed.word}. Did you mean ${parsed.suggestion}?`)
      return
    }
    const member = memberOf(guildMember)
    const quiet = casino.quietSeconds()
    const mayBeAsleep = quiet === null || quiet >= COLD_AFTER_SECONDS
    typeIfSlow(message.id, message.channel, mayBeAsleep ? 0 : typingAfterMs)
    try {
      switch (parsed.command) {
        case 'bj':
          return await blackjackCommand(message, member, parsed.args)
        case 'work':
          return await workCommand(message, member)
        case 'bal':
          return await balanceCommand(message, member)
        case 'help':
          await hint(message, helpText(PREFIX, deps.minBet), hintMs * 3)
          return
      }
    } finally {
      stopTyping(message.id)
    }
  }

  async function moveClick(
    interaction: ButtonInteraction,
    action: ButtonAction & { kind: 'move' },
  ) {
    const trace = new Trace('button', action.move, interaction.id)
    const click = new Click(interaction, trace, deferAfterMs)
    if (busy.has(action.roundId)) {
      await click.ignore()
      return
    }
    busy.add(action.roundId)
    const member = clickerOf(interaction)
    try {
      const play = await casino.call<Play>('POST', '/api/blackjack/move', {
        member,
        body: { move: action.move, roundId: action.roundId, steps: action.steps },
        key: `dc-${interaction.id}`,
        sink: trace,
      })
      await showHand(click.surface(), play, member, action.move, trace)
    } catch (error) {
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      if (['stale_move', 'no_round', 'round_closed'].includes(error.code)) {
        // The hand moved on (played on the site, clicked twice, or stood by
        // the table while idle): show it on this message as it is now.
        const now = await findHand(member, trace, (round) => round.id === action.roundId).catch(
          () => null,
        )
        if (now) {
          await showHand(click.surface(), now, member, 'deal', trace, { again: true })
          return
        }
        timings.add(trace.sample(await click.notice('That hand is over. Deal a new one.')))
        return
      }
      timings.add(trace.sample(await click.notice(refusalText(error))))
    } finally {
      click.stopTimer()
      busy.delete(action.roundId)
    }
  }

  async function againClick(
    interaction: ButtonInteraction,
    action: ButtonAction & { kind: 'again' },
  ) {
    const trace = new Trace('button', 'again', interaction.id)
    const member = clickerOf(interaction)
    if (dealing.has(member.id)) {
      await interaction.deferUpdate()
      return
    }
    dealing.add(member.id)
    const before = interaction.message.components
      .map((component) => component.toJSON())
      .filter((json): json is APIContainerComponent => json.type === ComponentType.Container)
    // The old hand keeps its result and loses its button at once, while the
    // casino deals the next one, which then waits only for the slower of the two.
    const stripped = interaction.update(withoutButtons(before))
    stripped.catch(() => undefined)
    const { channel } = interaction
    typeIfSlow(interaction.id, channel && 'sendTyping' in channel ? channel : null)
    let shownOn: Surface | null = null
    const surface: Surface = {
      async first(payload) {
        stopTyping(interaction.id)
        const answered = await stripped.then(
          () => true,
          (error: unknown) => {
            console.error('[discord] could not answer a Deal again click', error)
            return false
          },
        )
        // Discord takes no answer to a click it has given up on, but the hand
        // is dealt: it goes up as a reply under the old one, which loses its
        // button by an ordinary edit.
        if (!answered) {
          void interaction.message.edit(withoutButtons(before)).catch(() => undefined)
        }
        shownOn = answered
          ? followUpSurface(interaction)
          : replySurface((shown) => interaction.message.reply({ ...shown, failIfNotExists: false }))
        return shownOn.first(payload)
      },
      next(payload) {
        if (!shownOn) throw new Error('No hand to edit yet')
        return shownOn.next(payload)
      },
    }
    try {
      await deal(surface, member, String(action.bet), `dc-${interaction.id}`, trace)
    } catch (error) {
      stopTyping(interaction.id)
      await stripped.catch(() => undefined)
      if (!interaction.replied) throw error
      // No new hand to show: the old one gets its button back.
      await interaction
        .editReply({ flags: MessageFlags.IsComponentsV2, components: before })
        .catch(() => undefined)
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      const sent = await interaction
        .followUp({ content: refusalText(error), flags: MessageFlags.Ephemeral })
        .catch(() => null)
      timings.add(trace.sample(sent?.createdTimestamp ?? Date.now()))
    } finally {
      stopTyping(interaction.id)
      dealing.delete(member.id)
    }
  }

  /** When the bot last started the casino's function for someone typing. */
  let warmedAt = 0

  /**
   * A member with the role started typing in the channel: likely a command
   * on its way. If the casino has been quiet a while, its function may have
   * gone cold, so it starts now and the command finds it ready.
   */
  function onTyping(typing: Typing): void {
    if (typing.channel.id !== config.channelId || !typing.inGuild()) return
    if (!hasRole(typing.member, config.roleId)) return
    const quiet = casino.quietSeconds()
    const now = Date.now()
    if (quiet !== null && quiet < WARM_AFTER_SECONDS) return
    if (now - warmedAt < WARM_AFTER_SECONDS * 1000) return
    warmedAt = now
    void casino.warm()
  }

  /**
   * Called every KEEP_WARM_EVERY_MS. On a night with players, starts the
   * casino's function before it goes cold, so a click after a long pause
   * waits only for the database. An hour after the last call it stops.
   */
  function keepWarm(now = Date.now()): void {
    const quiet = casino.quietSeconds(now)
    if (quiet === null || quiet < KEEP_WARM_EVERY_MS / 1000 || quiet > KEEP_WARM_FOR_SECONDS) {
      return
    }
    if (now - warmedAt < WARM_AFTER_SECONDS * 1000) return
    warmedAt = now
    void casino.warm()
  }

  async function onInteraction(interaction: Interaction): Promise<void> {
    if (!interaction.isButton()) return
    const action = parseButtonId(interaction.customId)
    if (!action) return
    if (interaction.channelId !== config.channelId || !hasRole(interaction.member, config.roleId)) {
      await interaction.deferUpdate()
      return
    }
    if (interaction.user.id !== action.ownerId) {
      await interaction.reply({
        content: `That is <@${action.ownerId}>’s hand. Deal your own with ${PREFIX}bj 100.`,
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    if (action.kind === 'move') await moveClick(interaction, action)
    else await againClick(interaction, action)
  }

  return { onMessage, onInteraction, onTyping, keepWarm }
}
