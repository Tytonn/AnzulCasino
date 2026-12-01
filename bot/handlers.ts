/**
 * What the bot does with a message or a button click in its channel: it
 * checks who is asking, reads the command, and hands it to the feature that
 * plays it (bot/blackjack.ts, bot/economy.ts and the rest, through bot/kit.ts).
 *
 * - Only the one channel, and only members with the one role; everyone else
 *   is ignored (Tyton, Dec 1, 2026). A button pressed by someone without the
 *   role is acknowledged and nothing happens.
 * - Typed commands stay: the bot never deletes a member's message and never
 *   needs Manage Messages. Results answer in public and stay. Hints and
 *   refusals answer in public and delete themselves after a while; a refused
 *   button click answers only the member who pressed it.
 * - A typed command the casino is slow to answer (a database waking up)
 *   shows the bot typing until its reply is in.
 * - Each command and click is timed into the casino's log (bot/timing.ts).
 * - A member the casino takes in for the first time, on any command or
 *   click, gets a welcome in the channel (bot/help.ts), once.
 * - After a command or click the casino answered, news that rides on the
 *   awake database may follow (bot/news.ts).
 */
import type {
  ButtonInteraction,
  Interaction,
  Message,
  ModalSubmitInteraction,
  Typing,
} from 'discord.js'
import { MessageFlags } from 'discord.js'

import { CONFIG } from '../shared/config.ts'
import {
  COLD_AFTER_SECONDS,
  type DiscordHello,
  type DiscordJoined,
} from '../shared/features/discord.ts'
import { blackjack } from './blackjack.ts'
import {
  type CommandName,
  DEFAULT_SETTINGS,
  parseCommand,
  type Settings,
  settingsFrom,
  SOON_KEYS,
  type SoonName,
} from './commands.ts'
import { coinflip } from './coinflip.ts'
import { economy } from './economy.ts'
import { heist } from './heist.ts'
import { help, welcomeView } from './help.ts'
import {
  type ButtonHandler,
  clickerOf,
  type CommandCall,
  createKit,
  type Deps,
  type Feature,
  hasRole,
  memberOf,
  type ModalHandler,
  type PostChannel,
} from './kit.ts'
import { news } from './news.ts'
import { roulette } from './roulette.ts'
import { shop } from './shop.ts'
import { standings } from './standings.ts'
import { Trace } from './timing.ts'
import type { Member } from './casino.ts'

export { DEFER_AFTER_MS, HINT_MS, NEWS_EVERY_MS, TYPING_AFTER_MS, type Deps } from './kit.ts'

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
/**
 * The casino's settings (its command words, the smallest bet) are asked for
 * again after a call, at most this often: an admin's rename reaches the
 * channel within ten minutes of play, and never wakes the database.
 */
export const SETTINGS_EVERY_MS = 10 * 60_000

/** What a game still to come is called: "Russian roulette". */
function soonLabel(game: SoonName): string {
  return CONFIG[SOON_KEYS[game]].label
}

export function createHandlers(deps: Deps) {
  const { config, casino } = deps
  const settingsEvery =
    deps.settingsEveryMs === undefined ? SETTINGS_EVERY_MS : deps.settingsEveryMs
  let settings: Settings = { ...DEFAULT_SETTINGS, minBet: deps.minBet }
  const kit = createKit(deps, () => settings)
  const features: Feature[] = [
    blackjack(kit),
    roulette(kit),
    coinflip(kit),
    economy(kit),
    heist(kit),
    standings(kit),
    shop(kit),
    help(kit),
    news(kit),
  ]
  const commands = new Map<CommandName, (call: CommandCall) => Promise<void>>()
  const buttons = new Map<string, ButtonHandler>()
  const modals = new Map<string, ModalHandler>()
  for (const feature of features) {
    for (const [name, run] of Object.entries(feature.commands ?? {})) {
      if (run) commands.set(name as CommandName, run)
    }
    for (const [prefix, handler] of Object.entries(feature.buttons ?? {})) {
      buttons.set(prefix, handler)
    }
    for (const [prefix, handler] of Object.entries(feature.modals ?? {})) {
      modals.set(prefix, handler)
    }
  }

  /**
   * A trace that welcomes the member if the casino takes them in on its way:
   * the first time it hears of them, it makes their player, and the welcome
   * goes up in the channel before their command's answer. Posting it never
   * holds the command up.
   */
  function welcoming(trace: Trace, channel: PostChannel | null, member: Member): Trace {
    trace.joined = (joined: DiscordJoined) => {
      if (!joined.created || !channel) return
      channel.send(welcomeView(member.displayName, joined, settings)).catch((error: unknown) => {
        console.error('[discord] could not post a welcome', error)
      })
    }
    return trace
  }

  async function onMessage(message: Message): Promise<void> {
    if (message.channelId !== config.channelId) return
    for (const feature of features) feature.seen?.(message)
    if (message.author.bot || !message.inGuild()) return
    const parsed = parseCommand(message.content, settings)
    if (parsed.kind === 'ignore') return
    const guildMember =
      message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null))
    if (!guildMember || !hasRole(guildMember, config.roleId)) return
    const { prefix } = settings
    if (parsed.kind === 'unknown') {
      await kit.hint(
        message,
        `There is no ${prefix}${parsed.word}. Did you mean ${parsed.suggestion}?`,
      )
      return
    }
    if (parsed.kind === 'soon') {
      await kit.hint(
        message,
        `${soonLabel(parsed.game)} is not open yet. Type ${prefix}${settings.words.help[0] ?? 'help'} to see what plays here.`,
      )
      return
    }
    const run = commands.get(parsed.command)
    if (!run) return
    const member = memberOf(guildMember)
    const quiet = casino.quietSeconds()
    const mayBeAsleep = quiet === null || quiet >= COLD_AFTER_SECONDS
    kit.typeIfSlow(message.id, message.channel, mayBeAsleep ? 0 : kit.typingAfterMs)
    const callsBefore = casino.calls
    try {
      await run({
        message,
        member,
        args: parsed.args,
        called: `${prefix}${parsed.word}`,
        trace: welcoming(new Trace('command', parsed.command, message.id), message.channel, member),
      })
    } finally {
      kit.stopTyping(message.id)
    }
    if (casino.calls > callsBefore) answered(message.channel, member)
  }

  /** The casino answered, so its database is awake: news that rides on a call costs nothing now. */
  function answered(channel: PostChannel | null, member: Member): void {
    if (settingsEvery !== null && Date.now() - settingsAt >= settingsEvery) {
      hello().catch((error: unknown) => {
        console.error('[casino] could not read the settings; keeping the last', error)
      })
    }
    if (!channel) return
    for (const feature of features) {
      try {
        feature.afterCall?.(channel, member)
      } catch (error) {
        console.error('[bot] after a call', error)
      }
    }
  }

  /** Presses being answered, by member and message, for buttons that take one at a time. */
  const pressing = new Set<string>()

  /** The channel a click came from, if the bot can post in it. */
  function channelOf(interaction: ButtonInteraction | ModalSubmitInteraction): PostChannel | null {
    const channel = interaction.channel
    return channel?.isSendable() ? channel : null
  }

  async function onInteraction(interaction: Interaction): Promise<void> {
    if (interaction.isModalSubmit()) {
      const parts = interaction.customId.split(':')
      const handler = modals.get(parts[0] ?? '')
      if (!handler) return
      if (
        interaction.channelId !== config.channelId ||
        !hasRole(interaction.member, config.roleId)
      ) {
        await interaction.deferUpdate()
        return
      }
      const clicker = clickerOf(interaction)
      const callsBefore = casino.calls
      await handler.run({
        interaction,
        clicker,
        parts,
        trace: (name) =>
          welcoming(new Trace('button', name, interaction.id), channelOf(interaction), clicker),
      })
      if (casino.calls > callsBefore) answered(channelOf(interaction), clicker)
      return
    }
    if (!interaction.isButton()) return
    const parts = interaction.customId.split(':')
    const handler = buttons.get(parts[0] ?? '')
    if (!handler) return
    if (interaction.channelId !== config.channelId || !hasRole(interaction.member, config.roleId)) {
      await interaction.deferUpdate()
      return
    }
    const owner = handler.ownerOf?.(parts) ?? null
    if (owner && interaction.user.id !== owner) {
      await interaction.reply({
        content: handler.notYours?.(owner) ?? `That is <@${owner}>’s.`,
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const clicker = clickerOf(interaction)
    const pressed = handler.oneAtATime ? `${interaction.user.id}:${interaction.message.id}` : null
    if (pressed !== null) {
      if (pressing.has(pressed)) {
        await interaction.deferUpdate()
        return
      }
      pressing.add(pressed)
    }
    const callsBefore = casino.calls
    try {
      await handler.run({
        interaction,
        clicker,
        parts,
        trace: (name) =>
          welcoming(new Trace('button', name, interaction.id), channelOf(interaction), clicker),
      })
    } finally {
      if (pressed !== null) pressing.delete(pressed)
    }
    if (casino.calls > callsBefore) answered(channelOf(interaction), clicker)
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

  /** Takes the casino's command words and settings, as it last told the bot. */
  function useSettings(next: Settings): void {
    settings = next
  }

  /** When the bot last asked for the casino's settings. */
  let settingsAt = 0

  /** Asks the casino how it is set up, and takes its settings. */
  async function hello(): Promise<DiscordHello> {
    settingsAt = Date.now()
    const said = await casino.call<DiscordHello>('GET', '/api/discord/hello', { member: null })
    useSettings(settingsFrom(said.settings))
    return said
  }

  return {
    onMessage,
    onInteraction,
    onTyping,
    keepWarm,
    hello,
    useSettings,
    settings: () => settings,
  }
}
