/**
 * Reading typed commands (bot/commands.ts) the way the site's message box
 * does: the prefix and a word make a command, "..." and ".5" stay chat, a
 * slip one letter off gets a hint, a game still to come says so, and
 * anything else is left for other bots. The words are the casino's own, so
 * an admin's rename reaches the channel.
 */
import { describe, expect, it } from 'vitest'

import {
  called,
  DEFAULT_SETTINGS,
  distance,
  mentionedId,
  parseCommand,
  type Settings,
  settingsFrom,
  splitSide,
} from '../../../bot/commands.ts'
import { SIDE_WORDS } from '../../../bot/coinflip.ts'
import { configDefaults } from '../../../shared/config.ts'
import { discordSettings } from '../../../shared/features/discord.ts'

const command = (name: string, word: string, args = '') => ({
  kind: 'command',
  command: name,
  word,
  args,
})

describe('typed commands', () => {
  it('reads each command and its words, in any case, with what follows', () => {
    expect(parseCommand('.bj 100')).toEqual(command('bj', 'bj', '100'))
    expect(parseCommand('.blackjack half')).toEqual(command('bj', 'blackjack', 'half'))
    expect(parseCommand('  .BJ   2.5k  ')).toEqual(command('bj', 'bj', '2.5k'))
    expect(parseCommand('.work')).toEqual(command('work', 'work'))
    expect(parseCommand('.w')).toEqual(command('work', 'w'))
    expect(parseCommand('.bal')).toEqual(command('bal', 'bal'))
    expect(parseCommand('.balance <@412345678901234567>')).toEqual(
      command('bal', 'balance', '<@412345678901234567>'),
    )
    expect(parseCommand('.help')).toEqual(command('help', 'help'))
  })

  it('reads every game, income and steal command the bot plays', () => {
    expect(parseCommand('.roulette 50 red, 25 17')).toEqual(
      command('rl', 'roulette', '50 red, 25 17'),
    )
    expect(parseCommand('.rl 50 red')).toEqual(command('rl', 'rl', '50 red'))
    expect(parseCommand('.flip t 100')).toEqual(command('cf', 'flip', 't 100'))
    expect(parseCommand('.cf 50 heads')).toEqual(command('cf', 'cf', '50 heads'))
    expect(parseCommand('.slut')).toEqual(command('hustle', 'slut'))
    expect(parseCommand('.crime')).toEqual(command('crime', 'crime'))
    expect(parseCommand('.collect')).toEqual(command('collect', 'collect'))
    expect(parseCommand('.rob @alice')).toEqual(command('rob', 'rob', '@alice'))
    expect(parseCommand('.steal')).toEqual(command('rob', 'steal'))
    expect(parseCommand('.dep max')).toEqual(command('dep', 'dep', 'max'))
    expect(parseCommand('.withdraw 500')).toEqual(command('with', 'withdraw', '500'))
    expect(parseCommand('.top')).toEqual(command('lb', 'top'))
    expect(parseCommand('.store')).toEqual(command('shop', 'store'))
    expect(parseCommand('.admin')).toEqual(command('admin', 'admin'))
  })

  it('says a game still to come is coming', () => {
    expect(parseCommand('.crash 50')).toEqual({ kind: 'soon', game: 'crash', word: 'crash' })
    expect(parseCommand('.rr 100')).toEqual({ kind: 'soon', game: 'rr', word: 'rr' })
    expect(parseCommand('.Mines')).toEqual({ kind: 'soon', game: 'mines', word: 'mines' })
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
    expect(parseCommand('.cf100')).toEqual({
      kind: 'unknown',
      word: 'cf100',
      suggestion: '.cf 100',
    })
    expect(parseCommand('.wrok')).toEqual({ kind: 'unknown', word: 'wrok', suggestion: '.work' })
    expect(parseCommand('.bla')).toEqual({ kind: 'unknown', word: 'bla', suggestion: '.bal' })
    expect(parseCommand('.blakjak 5')).toMatchObject({ kind: 'unknown', suggestion: '.blackjack' })
    expect(parseCommand('.colect')).toMatchObject({ kind: 'unknown', suggestion: '.collect' })
    expect(parseCommand('.leaderbord')).toMatchObject({
      kind: 'unknown',
      suggestion: '.leaderboard',
    })
    // A game still to come gets no hint: the slip may be another bot's command.
    expect(parseCommand('.crsh')).toEqual({ kind: 'ignore' })
  })
})

describe('the casino’s words', () => {
  const renamed: Settings = settingsFrom({
    ...discordSettings(configDefaults()),
    prefix: '!',
    commands: {
      ...discordSettings(configDefaults()).commands,
      command_blackjack: ['jack', 'blackjack'],
      command_hustle: ['hustle'],
    },
  })

  it('takes the prefix and each command’s words from the casino', () => {
    expect(parseCommand('!jack 50', renamed)).toEqual(command('bj', 'jack', '50'))
    expect(parseCommand('!hustle', renamed)).toEqual(command('hustle', 'hustle'))
    expect(parseCommand('.bj 50', renamed)).toEqual({ kind: 'ignore' })
    expect(parseCommand('!slut', renamed)).toEqual({ kind: 'ignore' })
    expect(called(renamed, 'bj')).toBe('!jack')
    expect(called(DEFAULT_SETTINGS, 'rl')).toBe('.roulette')
  })

  it('keeps a command’s default words when the casino does not name it', () => {
    const partial = settingsFrom({ ...discordSettings(configDefaults()), commands: {} })
    expect(partial.words).toEqual(DEFAULT_SETTINGS.words)
  })
})

describe('what follows a word', () => {
  it('reads a member mention, with or without the nickname mark', () => {
    expect(mentionedId('<@412345678901234567>')).toBe('412345678901234567')
    expect(mentionedId(' <@!412345678901234567> ')).toBe('412345678901234567')
    expect(mentionedId('@alice')).toBeNull()
    expect(mentionedId('<@123>')).toBeNull()
    expect(mentionedId('<#412345678901234567>')).toBeNull()
  })

  it('takes the side out of a coin flip wherever it stands', () => {
    expect(splitSide('50 heads', SIDE_WORDS)).toEqual({ ok: true, rest: '50', side: 'heads' })
    expect(splitSide('T 100', SIDE_WORDS)).toEqual({ ok: true, rest: '100', side: 'tails' })
    expect(splitSide('half', SIDE_WORDS)).toEqual({ ok: true, rest: 'half', side: null })
    expect(splitSide('h 50 head', SIDE_WORDS)).toEqual({ ok: true, rest: '50', side: 'heads' })
    expect(splitSide('h 50 t', SIDE_WORDS)).toEqual({
      ok: false,
      error: 'Pick one: heads or tails.',
    })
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
