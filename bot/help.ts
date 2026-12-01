/**
 * .help: every command the bot plays, with the casino's own words for them
 * (an admin's rename shows here too), and .admin, which points to the admin
 * panel on the site: the bot never changes the casino's settings.
 */
import { formatMultiplier } from '../shared/chips.ts'
import { winMultiplier } from '../shared/games/coinflip.ts'
import { called, type CommandName, type Settings } from './commands.ts'
import type { Feature, Kit } from './kit.ts'
import { ACCENT, container, divider, type Payload, plainName, text } from './ui.ts'

/** .help: the commands in four groups, each with an example and what it does. */
export function helpView(settings: Settings): Payload {
  const c = (name: CommandName, after = '') =>
    `\`${called(settings, name)}${after ? ` ${after}` : ''}\``
  const flip = formatMultiplier(winMultiplier(settings.coinflipEdgePct))
  return container(ACCENT.play, [
    text(
      `### 🎰 Anzul Casino\n-# Every game plays here. A bet can be 50, 2.5k, half or all, from ${settings.minBet}.`,
    ),
    divider,
    text(
      [
        '**Games**',
        `${c('bj', '100')} Blackjack: hit, stand, double and split on buttons.`,
        `${c('rl', '50 red')} Roulette: joins the open spin, or starts one. Several bets: ${c('rl', '50 red, 25 17')}.`,
        `${c('cf', '50 heads')} Coin flip: call heads or tails; a win pays ${flip}.`,
      ].join('\n'),
    ),
    text(
      [
        '**Earning**',
        `${c('work')} Work: a few chips, and it never fails.`,
        `${c('hustle')} ${plainName(settings.hustleName)}: more chips, or a fine.`,
        `${c('crime')} Crime: a big payout or a big fine, then a long wait.`,
        `${c('collect')} Your rank's income and the daily streak bonus.`,
      ].join('\n'),
    ),
    text(
      [
        '**Steals and the vault**',
        `${c('rob', '@player')} Try to steal from a player. ${c('rob')} alone lists who you can rob.`,
        `${c('dep', '500')} and ${c('with', '500')} Lock chips in the vault, safe from steals, or take them out. One move a day.`,
        `${c('shop')} Shields, an extra steal attempt and the next rank.`,
      ].join('\n'),
    ),
    text(
      [
        '**Standings**',
        `${c('bal')} Your chips, vault, rank and place. ${c('bal', '@player')} for someone else's.`,
        `${c('lb')} The season's leaderboard.`,
      ].join('\n'),
    ),
  ])
}

export function help(kit: Kit): Feature {
  return {
    commands: {
      async help(call) {
        const sent = await kit.reply(call.message, helpView(kit.settings()))
        setTimeout(() => void sent.delete().catch(() => undefined), kit.hintMs * 3).unref()
      },
      async admin(call) {
        await kit.hint(
          call.message,
          `The admin panel is on the site: ${kit.config.casinoUrl}/admin. The bot never changes the casino’s settings.`,
        )
      },
    },
  }
}
