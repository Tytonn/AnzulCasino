/**
 * Income in the channel: .work, the third command (.slut, its name a
 * setting) and .crime post their result for everyone, as the site does
 * (Tyton, Nov 22, 2026), and .collect takes the rank income and the streak
 * bonus. A cooldown answers with when the command is ready again, counted
 * down live by Discord.
 */
import { retellLine } from '../shared/chat.ts'
import { formatChips } from '../shared/chips.ts'
import type {
  CollectResponse,
  IncomeCommand,
  IncomeResponse,
  IncomeResult,
} from '../shared/features/economy.ts'
import { commandName } from '../shared/features/economy.ts'
import type { CommandName } from './commands.ts'
import type { CommandCall, Feature, Kit } from './kit.ts'
import {
  ACCENT,
  container,
  ICONS,
  type Payload,
  plainName,
  relativeTime,
  signed,
  text,
  tierName,
} from './ui.ts'

/** Each income command's mark, after the site's icons: a briefcase, lips, handcuffs. */
export const INCOME_ICONS: Record<IncomeCommand, string> = {
  work: ICONS.work,
  hustle: ICONS.hustle,
  crime: ICONS.crime,
}

/**
 * An income result as the room reads it, led by its command's mark: "💼
 * **Tyton** parked cars for the high rollers. **+4**", then when it is ready
 * again and the balance. A big score the site posts for everyone gets a
 * heading too.
 */
export function incomeView(
  result: IncomeResult,
  balance: number,
  name: string,
  hustleName: string,
): Payload {
  const marker = '\u0001'
  const told = retellLine(result.line, marker)
  const bold = `**${plainName(name)}**`
  const line = told.includes(marker)
    ? told.split(marker).join(bold)
    : `${bold} · ${plainName(result.line)}`
  const fined = result.outcome === 'fined'
  const amount = fined ? -result.amount : result.amount
  const parts = []
  if (result.posted) parts.push(text(`### ${ICONS.bigWin} Big score`))
  parts.push(text(`${INCOME_ICONS[result.command]} ${line} **${signed(amount)}**`))
  const label = commandName(result.command, hustleName)
  const notes = [`${label} again ${relativeTime(result.readyAt)}`]
  if (fined && result.drawn > result.amount) {
    notes.push(`the fine was ${formatChips(result.drawn)}, more than the wallet held`)
  }
  notes.push(`Balance ${formatChips(balance)}`)
  parts.push(text(`-# ${notes.join(' · ')}`))
  return container(fined ? ACCENT.loss : ACCENT.win, parts)
}

/** .collect: what came in, and the streak. */
export function collectView(answer: CollectResponse, name: string): Payload {
  const { income, bonus, streak } = answer.collected
  const { state } = answer
  const parts: string[] = []
  if (income > 0) parts.push(`${tierName(state.income.tier)} rank income ${formatChips(income)}`)
  if (bonus > 0) parts.push(`the day ${streak} streak bonus ${formatChips(bonus)}`)
  const what = parts.length > 0 ? `: ${parts.join(' and ')}` : ''
  const notes = [
    bonus > 0
      ? `${ICONS.streak} Day ${streak} streak · tomorrow ${signed(state.streak.nextBonus)}`
      : `${ICONS.streak} Streak bonus collected today`,
    `${tierName(state.income.tier)} rank pays ${formatChips(state.income.perDay)} a day`,
    `Balance ${formatChips(answer.wallet.balance)}`,
  ]
  return container(ACCENT.win, [
    text(`${ICONS.collect} **${plainName(name)}** collected **${signed(income + bonus)}**${what}.`),
    text(`-# ${notes.join(' · ')}`),
  ])
}

const INCOME: Partial<Record<CommandName, IncomeCommand>> = {
  work: 'work',
  hustle: 'hustle',
  crime: 'crime',
}

export function economy(kit: Kit): Feature {
  function income(command: IncomeCommand) {
    return (call: CommandCall) =>
      kit.answer(
        call,
        async () => {
          const done = await kit.casino.call<IncomeResponse>('POST', `/api/economy/${command}`, {
            member: call.member,
            body: {},
            key: `dc-${call.message.id}`,
            sink: call.trace,
          })
          return incomeView(
            done.result,
            done.wallet.balance,
            call.member.displayName,
            kit.settings().hustleName,
          )
        },
        (error) => {
          const readyAt = error.extra.readyAt
          if (error.code !== 'cooldown' || typeof readyAt !== 'string') return null
          const label = commandName(command, kit.settings().hustleName)
          return `${INCOME_ICONS[command]} ${label} is ready again ${relativeTime(readyAt)}.`
        },
      )
  }

  const commands: Feature['commands'] = {
    collect: (call) =>
      kit.answer(call, async () => {
        const done = await kit.casino.call<CollectResponse>('POST', '/api/economy/collect', {
          member: call.member,
          body: {},
          key: `dc-${call.message.id}`,
          sink: call.trace,
        })
        return collectView(done, call.member.displayName)
      }),
  }
  for (const [name, command] of Object.entries(INCOME)) {
    commands[name as CommandName] = income(command)
  }
  return { commands }
}
