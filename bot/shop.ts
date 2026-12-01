/**
 * The shop: a shield charge, the day's extra steal attempt, and the next
 * rank, with a button for each. How many shield charges a player holds is
 * theirs alone (spec: Steal, shields and vault), so the shop opens only for
 * the member who asked: .shop posts a button, and the shop it opens is shown
 * to them alone. A purchase answers on the shop itself, which then shows
 * what is left to buy; a rank bought is news the casino posts for everyone.
 *
 * Prices are the casino's: a share of the wallet with a floor. A button
 * shows the price when the shop was opened; the casino charges the price at
 * the moment of the purchase, and the shop says what it was.
 */
import { type ButtonInteraction, ButtonStyle, MessageFlags } from 'discord.js'

import { formatChips } from '../shared/chips.ts'
import type { DiscordShop } from '../shared/features/discord.ts'
import type { TierResponse } from '../shared/features/economy.ts'
import {
  extraAttemptPrice,
  type ExtraAttemptResponse,
  type ShieldResponse,
  shieldPrice,
} from '../shared/features/heist.ts'
import { isTier, type Tier } from '../shared/tiers.ts'
import { CasinoError, type Member } from './casino.ts'
import { called, type Settings } from './commands.ts'
import { Click, codeOf, type Feature, type Kit, refusalText } from './kit.ts'
import type { Trace } from './timing.ts'
import {
  ACCENT,
  button,
  container,
  divider,
  ICONS,
  type Payload,
  plainName,
  relativeTime,
  row,
  text,
  TIER_COLORS,
  tierName,
} from './ui.ts'

/** Everything the shop shows, in one answer of the casino. */
export type ShopFacts = DiscordShop

export type ShopItem = 'open' | 'shield' | 'extra' | 'rank'

/** A shop button: what it does and the member it is for. A rank names itself. */
export function shopId(item: ShopItem, ownerId: string, tier?: Tier): string {
  return item === 'rank' ? `shop:rank:${tier}:${ownerId}` : `shop:${item}:${ownerId}`
}

export function parseShopId(
  parts: readonly string[],
): { item: ShopItem; tier: Tier | null; ownerId: string } | null {
  const owner = parts.at(-1) ?? ''
  if (parts[0] !== 'shop' || !/^\d{17,20}$/.test(owner)) return null
  if (
    (parts[1] === 'open' || parts[1] === 'shield' || parts[1] === 'extra') &&
    parts.length === 3
  ) {
    return { item: parts[1], tier: null, ownerId: owner }
  }
  if (parts[1] === 'rank' && parts.length === 4 && isTier(parts[2] ?? '')) {
    return { item: 'rank', tier: parts[2] as Tier, ownerId: owner }
  }
  return null
}

export function shopView(input: {
  name: string
  ownerId: string
  facts: ShopFacts
  settings: Settings
  now: number
  /** What the last purchase did, above the shelf. */
  note?: string
}): Payload {
  const { facts, settings, now } = input
  const { heist, economy } = facts
  const wallet = BigInt(facts.balance)
  const parts = []
  const tier = economy?.income.tier ?? 'base'
  parts.push(
    text(
      `### ${ICONS.shop} Shop · ${plainName(input.name)}\n-# Only you see this · Wallet ${formatChips(facts.balance)} · ${tierName(tier)} rank${input.note ? `\n${input.note}` : ''}`,
    ),
  )
  parts.push(divider)

  const buttons = []
  const open = heist.phase === 'open'

  // A shield charge.
  const shield = Number(
    shieldPrice(wallet, {
      shield_price_pct: settings.shieldPricePct,
      shield_price_min: BigInt(settings.shieldPriceMin),
    }),
  )
  const charges = heist.me.charges
  const week = heist.me.shieldsThisWeek
  let shieldWhy: string | null = null
  if (!open) shieldWhy = 'Not while steals are closed'
  else if (charges >= settings.shieldMaxCharges) shieldWhy = 'The most you can hold'
  else if (week >= settings.shieldWeeklyLimit) {
    shieldWhy = `${week} of ${settings.shieldWeeklyLimit} bought this week${heist.me.weekEndsAt ? `, more ${relativeTime(heist.me.weekEndsAt)}` : ''}`
  } else if (wallet < BigInt(shield)) shieldWhy = 'Not enough in your wallet'
  parts.push(
    text(
      `${ICONS.shield} **Shield charge** · ${formatChips(shield)}\n-# Blocks the next steal on you. You hold ${charges} of ${settings.shieldMaxCharges}${shieldWhy ? ` · ${shieldWhy}` : ` · ${week} of ${settings.shieldWeeklyLimit} bought this week`}`,
    ),
  )
  buttons.push(
    button({
      id: shopId('shield', input.ownerId),
      label: `Shield · ${formatChips(shield)}`,
      emoji: ICONS.shield,
      disabled: shieldWhy !== null,
    }),
  )

  // The day's extra steal attempt.
  const extra = Number(
    extraAttemptPrice(wallet, {
      extra_steal_price_pct: settings.extraStealPricePct,
      extra_steal_price_min: BigInt(settings.extraStealPriceMin),
    }),
  )
  let extraWhy: string | null = null
  if (!open) extraWhy = 'Not while steals are closed'
  else if (heist.me.extraBought) extraWhy = 'Bought today'
  else if (wallet < BigInt(extra)) extraWhy = 'Not enough in your wallet'
  parts.push(
    text(
      `${ICONS.extraAttempt} **Extra steal attempt** · ${formatChips(extra)}\n-# One more steal today: ${heist.me.attemptsUsed} of ${heist.me.attemptsAllowed} used${extraWhy ? ` · ${extraWhy}` : ''}`,
    ),
  )
  buttons.push(
    button({
      id: shopId('extra', input.ownerId),
      label: `Attempt · ${formatChips(extra)}`,
      emoji: ICONS.extraAttempt,
      disabled: extraWhy !== null,
    }),
  )

  // The next rank.
  const next = economy?.ranks.next ?? null
  if (economy && next) {
    let rankWhy: string | null = null
    const unlocksAt = Date.parse(next.unlocksAt)
    if (Date.parse(economy.ranks.closesAt) <= now)
      rankWhy = 'Rank purchases are closed for the season'
    else if (unlocksAt > now) rankWhy = `Unlocks ${relativeTime(next.unlocksAt)}`
    else if (economy.ranks.boughtToday) rankWhy = 'One rank a day: bought today'
    else if (facts.balance < next.price) rankWhy = 'Not enough in your wallet'
    parts.push(
      text(
        `${ICONS.rank} **${tierName(next.tier)} rank** · ${formatChips(next.price)}\n-# Income ${formatChips(next.perDay)} a day, up from ${formatChips(economy.income.perDay)}${rankWhy ? ` · ${rankWhy}` : ''}`,
      ),
    )
    buttons.push(
      button({
        id: shopId('rank', input.ownerId, next.tier),
        label: `${tierName(next.tier)} · ${formatChips(next.price)}`,
        emoji: ICONS.rank,
        style: ButtonStyle.Primary,
        disabled: rankWhy !== null,
      }),
    )
  } else if (economy) {
    parts.push(
      text(
        `${ICONS.topRank} **${tierName(tier)} rank**\n-# The top rank: there is nothing higher.`,
      ),
    )
  }

  parts.push(row(buttons))
  return container(isTier(tier) && tier !== 'base' ? TIER_COLORS[tier] : ACCENT.play, parts)
}

/** What .shop posts: the button that opens the member's shop, for them alone. */
export function shopDoorView(name: string, ownerId: string): Payload {
  return container(ACCENT.play, [
    text(
      `${ICONS.shop} **${plainName(name)}**, your shop is open: shields, an extra steal attempt and the next rank.\n-# Only you see what is inside.`,
    ),
    row([
      button({
        id: shopId('open', ownerId),
        label: 'Open my shop',
        emoji: ICONS.shop,
        style: ButtonStyle.Primary,
      }),
    ]),
  ])
}

/** How long the door to a shop stays up. */
export const DOOR_MS = 120_000

export function shop(kit: Kit): Feature {
  const { casino, timings } = kit

  function facts(member: Member, trace: Trace): Promise<ShopFacts> {
    return casino.call<ShopFacts>('GET', '/api/discord/shop', { member, sink: trace })
  }

  function view(member: Member, shown: ShopFacts, note?: string) {
    return shopView({
      name: member.displayName,
      ownerId: member.id,
      facts: shown,
      settings: kit.settings(),
      now: Date.now(),
      note,
    })
  }

  /**
   * Opens the shop for the member alone. Three answers from the casino can
   * take longer than Discord waits for a click, so a slow casino gets
   * Discord told to wait first.
   */
  async function open(interaction: ButtonInteraction, member: Member, trace: Trace) {
    let deferring: Promise<unknown> | null = null
    const timer = setTimeout(() => {
      trace.deferred = true
      deferring = interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => undefined)
    }, kit.deferAfterMs)
    try {
      const shown = view(member, await facts(member, trace))
      clearTimeout(timer)
      if (deferring) {
        await deferring
        const sent = await interaction.editReply(shown)
        timings.add(trace.sample(sent.editedTimestamp ?? Date.now()))
        return
      }
      const answer = await interaction.reply({
        components: shown.components,
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        withResponse: true,
      })
      timings.add(trace.sample(answer.resource?.message?.createdTimestamp ?? Date.now()))
    } catch (error) {
      clearTimeout(timer)
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      if (deferring) await deferring
      const words = refusalText(error, kit.settings())
      if (interaction.deferred || interaction.replied) {
        const sent = await interaction.editReply({ content: words })
        timings.add(trace.sample(sent.editedTimestamp ?? Date.now()))
      } else {
        const answer = await interaction.reply({
          content: words,
          flags: MessageFlags.Ephemeral,
          withResponse: true,
        })
        timings.add(trace.sample(answer.resource?.message?.createdTimestamp ?? Date.now()))
      }
    }
  }

  return {
    commands: {
      async shop(call) {
        const sent = await kit.reply(
          call.message,
          shopDoorView(call.member.displayName, call.member.id),
        )
        setTimeout(() => void sent.delete().catch(() => undefined), DOOR_MS).unref()
      },
    },
    buttons: {
      shop: {
        ownerOf: (parts) => parseShopId(parts)?.ownerId ?? null,
        notYours: () =>
          `That is someone else’s shop. Open your own with ${called(kit.settings(), 'shop')}.`,
        oneAtATime: true,
        async run(call) {
          const { interaction, clicker: member } = call
          const action = parseShopId(call.parts)
          if (!action) return void (await interaction.deferUpdate())
          const trace = call.trace(action.item)
          if (action.item === 'open') return open(interaction, member, trace)
          const click = new Click(interaction, trace, kit.deferAfterMs)
          const key = `dc-${interaction.id}`
          try {
            let note: string
            if (action.item === 'shield') {
              const done = await casino.call<ShieldResponse>('POST', '/api/heist/shield', {
                member,
                body: {},
                key,
                sink: trace,
              })
              note = `${ICONS.shield} Bought a shield charge for **${formatChips(done.price)}**. You hold ${done.charges}.`
            } else if (action.item === 'extra') {
              const done = await casino.call<ExtraAttemptResponse>(
                'POST',
                '/api/heist/extra-attempt',
                { member, body: {}, key, sink: trace },
              )
              note = `${ICONS.extraAttempt} Bought an extra steal attempt for **${formatChips(done.price)}**: ${done.attemptsAllowed} today.`
            } else {
              const done = await casino.call<TierResponse>('POST', '/api/economy/tier', {
                member,
                body: { tier: action.tier },
                key,
                sink: trace,
              })
              note = `${ICONS.rank} Ranked up to **${tierName(done.bought.tier)}** for **${formatChips(done.bought.price)}**: ${formatChips(done.bought.income)} a day.`
            }
            const shown = await click.show(view(member, await facts(member, trace), note))
            timings.add(trace.sample(shown))
          } catch (error) {
            if (!(error instanceof CasinoError)) throw error
            trace.outcome = codeOf(error)
            timings.add(trace.sample(await click.notice(refusalText(error, kit.settings()))))
          } finally {
            click.stopTimer()
          }
        },
      },
    },
  }
}
