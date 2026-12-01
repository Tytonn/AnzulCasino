/**
 * Reading a typed command, as the site's message box does
 * (src/shell/stream/commands.ts): the prefix and a word make a command, so
 * "..." and ".5" stay chat. Each command's words are its setting in the
 * casino (shared/config.ts, command_*), so an admin's rename reaches Discord
 * too: the bot starts with the defaults and takes the casino's words when it
 * hears them (bot/handlers.ts). A word one letter off a command gets a
 * hint; anything else is left alone, since it may be another bot's.
 */
import { type CommandKey, CONFIG, configDefaults } from '../shared/config.ts'
import { discordSettings, type DiscordSettings } from '../shared/features/discord.ts'

/** The commands the bot plays, by its own short names. */
export const COMMAND_KEYS = {
  bj: 'command_blackjack',
  rl: 'command_roulette',
  cf: 'command_coinflip',
  work: 'command_work',
  hustle: 'command_hustle',
  crime: 'command_crime',
  collect: 'command_collect',
  rob: 'command_rob',
  dep: 'command_deposit',
  with: 'command_withdraw',
  bal: 'command_balance',
  lb: 'command_leaderboard',
  shop: 'command_shop',
  help: 'command_help',
  admin: 'command_admin',
} as const satisfies Record<string, CommandKey>
export type CommandName = keyof typeof COMMAND_KEYS

/** Games the casino has words for but no game yet: the bot says they are coming. */
export const SOON_KEYS = {
  crash: 'command_crash',
  mines: 'command_mines',
  plinko: 'command_plinko',
  slots: 'command_slots',
  rr: 'command_russian_roulette',
  race: 'command_race',
} as const satisfies Record<string, CommandKey>
export type SoonName = keyof typeof SOON_KEYS

/**
 * The casino's settings as the bot uses them (GET /api/discord/hello): the
 * numbers its answers name, and each command's words by the bot's own name
 * for it.
 */
export interface Settings extends DiscordSettings {
  words: Record<CommandName | SoonName, readonly string[]>
}

/** The bot's settings from the casino's. A command the casino does not name keeps its default words. */
export function settingsFrom(casino: DiscordSettings): Settings {
  const all: Record<string, CommandKey> = { ...COMMAND_KEYS, ...SOON_KEYS }
  const words = Object.fromEntries(
    Object.entries(all).map(([name, key]) => [name, casino.commands[key] ?? CONFIG[key].default]),
  ) as Settings['words']
  return { ...casino, words }
}

/** The casino's own defaults, until the bot hears its settings. */
export const DEFAULT_SETTINGS: Settings = settingsFrom(discordSettings(configDefaults()))

/** A command as the member typed it: ".bj", the first of its words. */
export function called(settings: Settings, name: CommandName | SoonName): string {
  return `${settings.prefix}${settings.words[name][0] ?? name}`
}

export type Parsed =
  | { kind: 'command'; command: CommandName; word: string; args: string }
  | { kind: 'soon'; game: SoonName; word: string }
  | { kind: 'unknown'; word: string; suggestion: string }
  | { kind: 'ignore' }

const COMMAND = /^([a-z][a-z0-9]*)([\s\S]*)$/i

export function parseCommand(content: string, settings: Settings = DEFAULT_SETTINGS): Parsed {
  const { prefix } = settings
  const textIn = content.trim()
  if (!prefix || !textIn.startsWith(prefix)) return { kind: 'ignore' }
  const match = COMMAND.exec(textIn.slice(prefix.length))
  if (!match) return { kind: 'ignore' }
  const word = (match[1] ?? '').toLowerCase()
  const args = (match[2] ?? '').trim()
  for (const command of Object.keys(COMMAND_KEYS) as CommandName[]) {
    if (settings.words[command].includes(word)) return { kind: 'command', command, word, args }
  }
  for (const game of Object.keys(SOON_KEYS) as SoonName[]) {
    if (settings.words[game].includes(word)) return { kind: 'soon', game, word }
  }
  const suggestion = suggest(word, settings)
  return suggestion ? { kind: 'unknown', word, suggestion } : { kind: 'ignore' }
}

/** Edits between two words: a letter added, dropped or changed, or two side by side swapped. */
export function distance(a: string, b: string): number {
  let before: number[] = []
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      )
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, (before[j - 2] ?? 0) + 1)
      }
      current[j] = best
    }
    before = previous
    previous = current
  }
  return previous[b.length] ?? 0
}

/** What a member probably meant, or null: ".bj50" ran into its amount; ".wrok" is one letter off. */
function suggest(word: string, settings: Settings): string | null {
  const { prefix } = settings
  // Only the bot's own commands: a game still to come is not worth a hint.
  const words = (Object.keys(COMMAND_KEYS) as CommandName[]).flatMap((c) => settings.words[c])
  for (const w of words) {
    const tail = word.slice(w.length)
    if (word.startsWith(w) && /^\d/.test(tail)) return `${prefix}${w} ${tail}`
  }
  // Only longer words: a one-letter slip on a two-letter word is likely another bot's command.
  if (word.length < 3) return null
  const most = word.length <= 4 ? 1 : 2
  let best: { word: string; edits: number } | null = null
  for (const w of words.filter((w) => w.length >= 3)) {
    const edits = distance(word, w)
    if (edits <= most && (!best || edits < best.edits)) best = { word: w, edits }
  }
  return best ? `${prefix}${best.word}` : null
}

// ---------------------------------------------------------------- what follows a word

/** A Discord mention of a member, <@123> or <@!123>, or null. */
export function mentionedId(text: string): string | null {
  const match = /^<@!?(\d{17,20})>$/.exec(text.trim())
  return match?.[1] ?? null
}

export type SideSplit<S extends string> =
  { ok: true; rest: string; side: S | null } | { ok: false; error: string }

/**
 * Takes a side the member named out of what they typed, wherever it stands,
 * as the site's message box does: "50 heads" and "t 50" both leave the bet.
 * Two different sides are refused.
 */
export function splitSide<S extends string>(
  args: string,
  sides: readonly (readonly [S, ...string[]])[],
): SideSplit<S> {
  let side: S | null = null
  const rest: string[] = []
  for (const token of args.split(/\s+/).filter(Boolean)) {
    const named = sides.find((words) => (words as readonly string[]).includes(token.toLowerCase()))
    if (!named) {
      rest.push(token)
      continue
    }
    if (side !== null && side !== named[0]) {
      return { ok: false, error: `Pick one: ${sides.map((words) => words[0]).join(' or ')}.` }
    }
    side = named[0]
  }
  return { ok: true, rest: rest.join(' '), side }
}
