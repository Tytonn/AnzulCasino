/**
 * Reading typed commands (bot/commands.ts) the way the site's message box
 * does: the prefix and a word make a command, "..." and ".5" stay chat, a
 * slip one letter off gets a hint, and anything else is left for other bots.
 */
import { describe, expect, it } from 'vitest'

import { distance, parseCommand } from '../../../bot/commands.ts'

describe('typed commands', () => {
  it('reads each command and its words, in any case, with what follows', () => {
    expect(parseCommand('.bj 100')).toEqual({ kind: 'command', command: 'bj', args: '100' })
    expect(parseCommand('.blackjack half')).toEqual({
      kind: 'command',
      command: 'bj',
      args: 'half',
    })
    expect(parseCommand('  .BJ   2.5k  ')).toEqual({ kind: 'command', command: 'bj', args: '2.5k' })
    expect(parseCommand('.work')).toEqual({ kind: 'command', command: 'work', args: '' })
    expect(parseCommand('.w')).toEqual({ kind: 'command', command: 'work', args: '' })
    expect(parseCommand('.bal')).toEqual({ kind: 'command', command: 'bal', args: '' })
    expect(parseCommand('.balance')).toEqual({ kind: 'command', command: 'bal', args: '' })
    expect(parseCommand('.help')).toEqual({ kind: 'command', command: 'help', args: '' })
  })

  it('leaves chat alone', () => {
    for (const text of ['hello', '...', '.5', '. bj 100', '', '.', 'bj 100', '!bj 100']) {
      expect(parseCommand(text), text).toEqual({ kind: 'ignore' })
    }
  })

  it('leaves other bots’ commands alone', () => {
    for (const text of ['.play song', '.rank', '.xp', '.bl', '.bjx']) {
      expect(parseCommand(text), text).toEqual({ kind: 'ignore' })
    }
  })

  it('suggests a command for a bet run into its word, or a slip of a letter or two', () => {
    expect(parseCommand('.bj50')).toEqual({ kind: 'unknown', word: 'bj50', suggestion: '.bj 50' })
    expect(parseCommand('.wrok')).toEqual({ kind: 'unknown', word: 'wrok', suggestion: '.work' })
    expect(parseCommand('.bla')).toEqual({ kind: 'unknown', word: 'bla', suggestion: '.bal' })
    expect(parseCommand('.blakjak 5')).toMatchObject({ kind: 'unknown', suggestion: '.blackjack' })
  })
})

describe('edit distance', () => {
  it('counts letters added, dropped or changed, and two swapped as one', () => {
    expect(distance('work', 'work')).toBe(0)
    expect(distance('wrk', 'work')).toBe(1)
    expect(distance('wrok', 'work')).toBe(1)
    expect(distance('hlep', 'help')).toBe(1)
    expect(distance('owrk', 'work')).toBe(1)
    expect(distance('', 'bal')).toBe(3)
    expect(distance('kitten', 'sitting')).toBe(3)
  })
})
