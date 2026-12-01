/**
 * Reading a typed command, as the site's message box does
 * (src/shell/stream/commands.ts): the prefix and a word make a command, so
 * "..." and ".5" stay chat. The words are the site's defaults from
 * shared/config.ts (.bj and .blackjack, .work and .w, .bal and .balance), and
 * .help. A word one letter off a command gets a hint; anything else is left
 * alone, since it may be another bot's.
 */
import { CONFIG } from '../shared/config.ts'

export type CommandName = 'bj' | 'work' | 'bal' | 'help'

const WORDS: Record<CommandName, readonly string[]> = {
  bj: CONFIG.command_blackjack.default,
  work: CONFIG.command_work.default,
  bal: CONFIG.command_balance.default,
  help: CONFIG.command_help.default,
}

export const PREFIX = CONFIG.command_prefix.default

export type Parsed =
  | { kind: 'command'; command: CommandName; args: string }
  | { kind: 'unknown'; word: string; suggestion: string }
  | { kind: 'ignore' }

const COMMAND = /^([a-z][a-z0-9]*)([\s\S]*)$/i

export function parseCommand(content: string, prefix = PREFIX): Parsed {
  const textIn = content.trim()
  if (!textIn.startsWith(prefix)) return { kind: 'ignore' }
  const match = COMMAND.exec(textIn.slice(prefix.length))
  if (!match) return { kind: 'ignore' }
  const word = (match[1] ?? '').toLowerCase()
  const args = (match[2] ?? '').trim()
  for (const [command, words] of Object.entries(WORDS) as [CommandName, readonly string[]][]) {
    if (words.includes(word)) return { kind: 'command', command, args }
  }
  const suggestion = suggest(word, prefix)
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
function suggest(word: string, prefix: string): string | null {
  const words = Object.values(WORDS).flat()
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
