/**
 * The casino's news in the channel (server/features/discord/news.ts): chat
 * drops with a Grab button, rank unlocks and rank-ups, steals and big wins
 * on the site, the season's last day.
 *
 * The bot asks for news after a command or a click the casino answered, at
 * most once a minute, so the database is awake for it anyway: news never
 * wakes it, and a channel nobody plays in gets none. A drop is a card anyone
 * with the role can grab from; a newer drop closes the older card.
 */
import { ButtonStyle, type Message } from 'discord.js'

import { formatChips } from '../shared/chips.ts'
import type { DropClaimResponse } from '../shared/features/economy.ts'
import type { DiscordNews, DiscordNewsItem } from '../shared/features/discord.ts'
import { CasinoError, type Member } from './casino.ts'
import { DEFAULT_SETTINGS, type Settings } from './commands.ts'
import {
  Click,
  codeOf,
  type Feature,
  forDiscord,
  type Kit,
  type PostChannel,
  refusalText,
} from './kit.ts'
import {
  ACCENT,
  button,
  container,
  ICONS,
  type Payload,
  plainName,
  relativeTime,
  row,
  text,
} from './ui.ts'

/** A post older than this says when it happened. */
const SAYS_WHEN_AFTER_MS = 90_000
/** Drop cards the bot remembers, newest kept. */
const DROPS_KEPT = 20

const TONE_ACCENT = { win: ACCENT.win, loss: ACCENT.loss, info: ACCENT.info } as const

/** A post's mark when its words do not start with one. */
function markOf(item: DiscordNewsItem): string {
  switch (item.kind) {
    case 'steal':
      return item.tone === 'win' ? ICONS.rob : item.tone === 'loss' ? ICONS.caught : ICONS.shield
    case 'round':
      return item.tone === 'loss' ? ICONS.bigLoss : ICONS.bigWin
    case 'income':
      return ICONS.crime
    default:
      return ICONS.news
  }
}

/**
 * Ends a line of news as a sentence. The site writes its results bare
 * ("Carol won 900 on Blackjack, 3x the bet"), and next to the bot's own
 * lines a missing stop reads as cut off.
 */
export function asSentence(words: string): string {
  const trimmed = words.trimEnd()
  return /[.!?…:)\p{Extended_Pictographic}\uFE0F]$/u.test(trimmed) ? trimmed : `${trimmed}.`
}

/** One post as a block of its own: its tone's color, its mark, its words. */
function newsBlock(
  item: DiscordNewsItem,
  now: number,
  settings: Settings,
): Payload['components'][number] {
  const words = plainName(asSentence(forDiscord(item.body, settings)))
  const line = /^\p{Extended_Pictographic}/u.test(item.body) ? words : `${markOf(item)} ${words}`
  const notes: string[] = []
  if (item.kind !== 'news') notes.push('On the site')
  if (now - Date.parse(item.createdAt) > SAYS_WHEN_AFTER_MS)
    notes.push(relativeTime(item.createdAt))
  const parts = [text(notes.length > 0 ? `${line}\n-# ${notes.join(' · ')}` : line)]
  return container(TONE_ACCENT[item.tone], parts).components[0]!
}

/** Several posts in one message, each in its own color, oldest first. */
export function newsView(
  items: readonly DiscordNewsItem[],
  now = Date.now(),
  settings: Settings = DEFAULT_SETTINGS,
): Payload {
  return {
    flags: container(ACCENT.info, []).flags,
    components: items.map((item) => newsBlock(item, now, settings)),
  }
}

// ---------------------------------------------------------------- drops

/** Why a drop card closed. */
export type DropClosed = 'empty' | 'newer' | 'over'

/** A drop card as the bot keeps it. */
export interface DropCard {
  id: number
  pot: number
  winners: number
  share: number
  /** Who grabbed a share, as far as the bot knows, first first. */
  names: string[]
  /** Shares taken, as the casino last said, the site's grabs included. */
  taken: number
  closed: DropClosed | null
}

export function dropId(id: number): string {
  return `drop:${id}`
}

/** "alice, bob and 2 more": who grabbed a share. */
function grabbers(card: DropCard): string | null {
  if (card.taken === 0) return null
  const named = card.names.slice(0, card.taken).map((name) => `**${plainName(name)}**`)
  const more = card.taken - named.length
  if (more > 0) named.push(more === 1 ? 'one more' : `${more} more`)
  const list =
    named.length <= 1 ? named.join('') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
  return `${ICONS.drop} ${list} grabbed ${card.taken === 1 ? 'a share' : 'shares'}.`
}

const CLOSED_NOTE: Record<DropClosed, string> = {
  empty: 'Every share is gone',
  newer: 'Closed: a newer drop landed',
  over: 'Closed: the season is over',
}

/** A chat drop: the pot, each share, who grabbed one, and a Grab button while shares last. */
export function dropView(card: DropCard): Payload {
  const each = formatChips(card.share)
  const open = card.closed === null && card.taken < card.winners
  const offer =
    card.winners === 1
      ? `**${formatChips(card.pot)}** for the first to grab it.`
      : `**${formatChips(card.pot)}** for the first ${card.winners} to grab it: **${each}** each.`
  const parts = [text(`### ${ICONS.drop} Chat drop!\n${offer}`)]
  const who = grabbers(card)
  if (who) parts.push(text(who))
  if (open) {
    const left = card.winners - card.taken
    parts.push(
      text(
        `-# ${left === 1 ? '1 share left' : `${left} shares left`} · on the site too, and it closes when the next drop lands`,
      ),
    )
    parts.push(
      row([
        button({
          id: dropId(card.id),
          label: `Grab ${each}`,
          emoji: ICONS.drop,
          style: ButtonStyle.Success,
        }),
      ]),
    )
  } else {
    parts.push(text(`-# ${CLOSED_NOTE[card.closed ?? 'empty']}`))
  }
  return container(open ? ACCENT.win : ACCENT.even, parts)
}

/** Refusals that mean the drop can no longer be grabbed by anyone. */
const CLOSES: Record<string, DropClosed> = {
  drop_empty: 'empty',
  drop_closed: 'newer',
  season_over: 'over',
}

export function news(kit: Kit): Feature {
  const { casino, timings } = kit
  /** The newest post the bot has seen; null until it first asks. */
  let cursor: number | null = null
  let askedAt = 0
  let asking = false
  /** A later ask, waiting out the minute. */
  let waiting: { cancel(): void } | null = null
  /** Drop cards by drop id, with the message each is on. */
  const drops = new Map<number, { card: DropCard; message: Message | null }>()

  async function show(channel: PostChannel, payload: Payload): Promise<Message | null> {
    try {
      return await channel.send(payload)
    } catch (error) {
      console.error('[news] could not post', error)
      return null
    }
  }

  /** Closes every open card older than this drop, so only the newest has a button. */
  async function closeOlder(id: number): Promise<void> {
    for (const [other, held] of drops) {
      if (other >= id || held.card.closed !== null) continue
      held.card.closed = 'newer'
      await held.message?.edit(dropView(held.card)).catch(() => undefined)
    }
  }

  async function postDrop(channel: PostChannel, item: DiscordNewsItem): Promise<void> {
    const drop = item.drop
    if (!drop || drops.has(drop.id)) return
    await closeOlder(drop.id)
    const card: DropCard = {
      id: drop.id,
      pot: drop.pot,
      winners: drop.winners,
      share: drop.share,
      names: drop.grabbed.map((g) => g.displayName),
      taken: drop.grabbed.length,
      closed: drop.open ? null : 'empty',
    }
    const held: { card: DropCard; message: Message | null } = { card, message: null }
    drops.set(drop.id, held)
    for (const old of [...drops.keys()].slice(0, Math.max(0, drops.size - DROPS_KEPT))) {
      drops.delete(old)
    }
    held.message = await show(channel, dropView(card))
  }

  /** Who the next ask is in the name of, and where its news goes: the latest call's. */
  let next: { channel: PostChannel; member: Member } | null = null
  /** A call came while an ask was out: its news may be newer than that ask saw. */
  let wanted = false

  async function ask(): Promise<void> {
    if (!next) return
    const { channel, member } = next
    askedAt = Date.now()
    asking = true
    try {
      const path = cursor === null ? '/api/discord/news' : `/api/discord/news?after=${cursor}`
      const found = await casino.call<DiscordNews>('GET', path, { member })
      cursor = Math.max(cursor ?? 0, found.latest)
      let batch: DiscordNewsItem[] = []
      const flush = async () => {
        if (batch.length > 0) await show(channel, newsView(batch, Date.now(), kit.settings()))
        batch = []
      }
      for (const item of found.items) {
        if (item.kind === 'drop') {
          await flush()
          await postDrop(channel, item)
        } else {
          batch.push(item)
        }
      }
      await flush()
    } catch (error) {
      // News is a nicety: a failed ask waits for the next command.
      if (!(error instanceof CasinoError)) console.error('[news] could not ask for news', error)
    } finally {
      asking = false
      if (wanted) {
        wanted = false
        request()
      }
    }
  }

  /** Asks now, or once the minute since the last ask is up, while the database is still awake. */
  function request(): void {
    const every = kit.newsEveryMs
    if (every === null || waiting) return
    if (asking) {
      wanted = true
      return
    }
    const wait = every - (Date.now() - askedAt)
    if (wait <= 0) {
      void ask()
      return
    }
    waiting = kit.later(wait, () => {
      waiting = null
      void ask()
    })
  }

  return {
    afterCall(channel, member) {
      next = { channel, member }
      request()
    },
    buttons: {
      drop: {
        oneAtATime: true,
        async run(call) {
          const { interaction, clicker, parts } = call
          const id = Number(parts[1])
          const trace = call.trace('grab')
          const click = new Click(interaction, trace, kit.deferAfterMs)
          const held = drops.get(id)
          try {
            const done = await casino.call<DropClaimResponse>('POST', '/api/economy/drops/claim', {
              member: clicker,
              body: { dropId: id },
              key: `dc-${interaction.id}`,
              sink: trace,
            })
            const now = done.state.drops.find((d) => d.id === id)
            const card: DropCard = held?.card ?? {
              id,
              pot: now?.pot ?? done.claimed.amount,
              winners: now?.winners ?? 1,
              share: now?.share ?? done.claimed.amount,
              names: [],
              taken: 0,
              closed: null,
            }
            if (!now) {
              card.names.push(clicker.displayName)
              card.taken += 1
            } else if (now.claims.length >= card.taken) {
              // The casino's list of who grabbed, in order, the site's grabs and
              // this one included. A grab answered at the same moment may know
              // less than one already shown; that one stays.
              const names = await kit.players.names(
                clicker,
                now.claims.map((claim) => claim.userId),
                trace,
              )
              card.names = now.claims.flatMap((claim) => {
                const name = names.get(claim.userId)
                return name ? [name] : []
              })
              card.taken = now.claims.length
            }
            if (now && !now.open) card.closed = card.taken >= card.winners ? 'empty' : 'newer'
            if (!held) drops.set(id, { card, message: null })
            timings.add(trace.sample(await click.show(dropView(card))))
          } catch (error) {
            if (!(error instanceof CasinoError)) throw error
            trace.outcome = codeOf(error)
            const closed = CLOSES[error.code]
            if (closed && held && held.card.closed === null) {
              held.card.closed = closed
              if (closed === 'empty') held.card.taken = held.card.winners
              await click.show(dropView(held.card))
            }
            timings.add(trace.sample(await click.notice(refusalText(error, kit.settings()))))
          } finally {
            click.stopTimer()
          }
        },
      },
    },
  }
}
