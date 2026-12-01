/**
 * .help: every command the bot plays, with the casino's own words for them
 * (an admin's rename shows here too), each led by the mark its card wears,
 * and .admin, which points to the admin panel on the site: the bot never
 * changes the casino's settings.
 *
 * A member's first command also brings a welcome (bot/handlers.ts): posted
 * once, the first time the casino takes them in, with their chips, where to
 * start, and a How to play button that shows .help to whoever presses it,
 * only them.
 */
import { ButtonStyle, MessageFlags } from 'discord.js'

import { formatChips, formatMultiplier } from '../shared/chips.ts'
import type { DiscordJoined } from '../shared/features/discord.ts'
import { winMultiplier } from '../shared/games/coinflip.ts'
import { called, type CommandName, type Settings } from './commands.ts'
import { type Emojis, textEmojis } from './emojis.ts'
import type { Feature, Kit } from './kit.ts'
import {
  ACCENT,
  button,
  container,
  divider,
  ICONS,
  type Payload,
  plainName,
  row,
  text,
} from './ui.ts'

/** The button on a welcome that shows .help, only to the member who presses it. */
export const HOW_TO_PLAY_ID = 'help:show'

/** A command as a member types it, set as code: `.bj 100`. */
function typed(settings: Settings) {
  return (name: CommandName, after = '') =>
    `\`${called(settings, name)}${after ? ` ${after}` : ''}\``
}

/**
 * .help: the commands in four groups, one to a line, each led by the mark
 * its card wears and set as it is typed, with a place to start at the top
 * and the finer points at the foot. Each line is short enough to fit a
 * phone's width, so the card reads without much scrolling.
 */
export function helpView(settings: Settings, emojis: Emojis = textEmojis): Payload {
  const c = typed(settings)
  const flip = formatMultiplier(winMultiplier(settings.coinflipEdgePct))
  const hustle = plainName(settings.hustleName)
  return container(ACCENT.play, [
    text(
      `### ${ICONS.casino} Anzul Casino\n-# New here? Start with ${c('bj', '100')}, and ${c('work')} when you run low.`,
    ),
    divider,
    text(
      [
        '**Games**',
        `${emojis.mark('cards')} ${c('bj', '100')} Blackjack`,
        `${emojis.mark('wheel')} ${c('rl', '50 red')} Roulette with everyone`,
        `${emojis.mark('coin')} ${c('cf', '50 heads')} Coin flip, pays ${flip}`,
      ].join('\n'),
    ),
    text(
      [
        '**Earning**',
        `${ICONS.work} ${c('work')} Work: a few chips, never fails`,
        `${ICONS.hustle} ${c('hustle')} ${hustle}: more chips, or a fine`,
        `${ICONS.crime} ${c('crime')} Crime: a big payout, or a big fine`,
        `${ICONS.collect} ${c('collect')} Rank income and the streak bonus`,
      ].join('\n'),
    ),
    text(
      [
        '**Steals and the vault**',
        `${ICONS.rob} ${c('rob')} Pick someone to rob`,
        `${ICONS.deposit} ${c('dep', '500')} ${c('with', '500')} The vault, safe from steals`,
        `${ICONS.shop} ${c('shop')} Shields, extra steals and ranks`,
      ].join('\n'),
    ),
    text(
      [
        '**Standings**',
        `${ICONS.balance} ${c('bal')} Your chips, vault and place`,
        `${ICONS.leaderboard} ${c('lb')} The leaderboard`,
      ].join('\n'),
    ),
    divider,
    text(
      [
        `-# A bet can be 50, 2.5k, half or all, from ${formatChips(settings.minBet)}.`,
        `-# Several roulette bets at once: ${c('rl', '50 red, 25 17')}.`,
        `-# Name a player for theirs: ${c('rob', '@player')}, ${c('bal', '@player')}. One vault move a day.`,
      ].join('\n'),
    ),
  ])
}

/**
 * A new member's welcome, posted once, the first time the casino takes them
 * in: their chips, where to start, and How to play.
 */
export function welcomeView(name: string, joined: DiscordJoined, settings: Settings): Payload {
  const c = typed(settings)
  const chips = joined.wallet
    ? `You start this season with **${formatChips(joined.wallet.balance)} chips**. `
    : ''
  return container(ACCENT.info, [
    text(
      `### ${ICONS.welcome} Welcome to Anzul Casino, ${plainName(name)}\n${chips}Every game plays right here: type a command, and its card comes up with buttons.`,
    ),
    text(`-# Try ${c('bj', '100')} or ${c('cf', '50 heads')} · ${c('work')} when you run low`),
    row([
      button({
        id: HOW_TO_PLAY_ID,
        label: 'How to play',
        emoji: ICONS.howToPlay,
        style: ButtonStyle.Primary,
      }),
    ]),
  ])
}

export function help(kit: Kit): Feature {
  return {
    commands: {
      async help(call) {
        const sent = await kit.reply(call.message, helpView(kit.settings(), kit.emojis))
        setTimeout(() => void sent.delete().catch(() => undefined), kit.hintMs * 3).unref()
      },
      async admin(call) {
        await kit.hint(
          call.message,
          `The admin panel is on the site: ${kit.config.casinoUrl}/admin. The bot never changes the casino’s settings.`,
        )
      },
    },
    buttons: {
      help: {
        // Anyone may press it: each sees the help on their own.
        async run(call) {
          const trace = call.trace('help')
          const shown = helpView(kit.settings(), kit.emojis)
          const answer = await call.interaction.reply({
            components: shown.components,
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            withResponse: true,
          })
          kit.timings.add(trace.sample(answer.resource?.message?.createdTimestamp ?? Date.now()))
        },
      },
    },
  }
}
