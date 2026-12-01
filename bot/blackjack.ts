/**
 * Blackjack in the channel: .bj 100 deals a hand on a message of its own,
 * each button edits it, a finished hand turns the dealer's cards one picture
 * at a time (bot/views.ts, framesFor), and Deal again posts the next hand as
 * a new message under it.
 *
 * A click is answered within Discord's 3 seconds: straight away with the new
 * table when the casino answers in time, else Discord is told to wait and
 * the table follows.
 */
import { type APIContainerComponent, ComponentType, MessageFlags } from 'discord.js'

import type { DiscordBalance } from '../shared/features/discord.ts'
import type { BlackjackDetail, Move } from '../shared/games/blackjack.ts'
import type { PlayResult, RoomState } from '../shared/rounds.ts'
import { CasinoError, type Member } from './casino.ts'
import { called } from './commands.ts'
import {
  type ButtonCall,
  Click,
  codeOf,
  type Feature,
  followUpSurface,
  type Kit,
  refusalText,
  replySurface,
  type Surface,
} from './kit.ts'
import type { Trace } from './timing.ts'
import { withoutButtons } from './ui.ts'
import { type ButtonAction, framesFor, parseButtonId, tableView } from './views.ts'

type Play = PlayResult<BlackjackDetail>

export function blackjack(kit: Kit): Feature {
  const { casino, timings } = kit
  /** Rounds with a click on its way, so a double click plays one move. */
  const busy = new Set<number>()
  /** Members whose Deal again is on its way, so a double click deals one hand. */
  const dealing = new Set<string>()

  /**
   * Plays out a hand's pictures on a surface, then logs the timing. `again`
   * shows a hand as it stands now, in one picture, with nothing replayed.
   */
  async function showHand(
    surface: Surface,
    play: Play,
    owner: Member,
    move: Move | 'deal',
    trace: Trace,
    options: { note?: string; again?: boolean } = {},
  ): Promise<void> {
    const { note } = options
    const all = framesFor(play.round, move)
    const frames = options.again ? all.slice(-1) : all
    let answeredAt = 0
    let lastAt: number | null = null
    // A picture is due its pause after the one before it was sent, so the
    // time Discord takes to show one comes out of the pause, not on top of it.
    let dueAt = 0
    for (const [index, frame] of frames.entries()) {
      if (index > 0) await kit.pause(Math.max(0, dueAt - Date.now()))
      const sentAt = Date.now()
      const payload = tableView({
        round: play.round,
        balance: play.wallet.balance,
        name: owner.displayName,
        ownerId: owner.id,
        cards: kit.emojis.card,
        mark: kit.emojis.mark('cards'),
        minBet: kit.settings().minBet,
        work: called(kit.settings(), 'work'),
        frame,
        move,
        note: index === 0 || frame.final ? note : undefined,
      })
      if (index === 0) answeredAt = await surface.first(payload)
      else lastAt = await surface.next(payload)
      dueAt = sentAt + frame.pauseMs
    }
    timings.add(trace.sample(answeredAt, lastAt))
  }

  /**
   * One of the member's hands as the table has it now, with their balance:
   * the open one, or a given one that ended in the last few minutes (the
   * room lists both). Null when the table has neither.
   */
  async function findHand(
    member: Member,
    trace: Trace,
    which: (round: Play['round']) => boolean,
  ): Promise<Play | null> {
    const [mine, room] = await Promise.all([
      casino.call<DiscordBalance>('GET', '/api/discord/balance', { member, sink: trace }),
      casino.call<RoomState<BlackjackDetail>>('GET', '/api/blackjack/room', {
        member,
        sink: trace,
      }),
    ])
    const round = room.rounds.find((r) => r.userId === mine.userId && which(r))
    return round
      ? {
          round,
          wallet: { seasonId: 0, balance: mine.balance, vault: mine.vault, version: 0 },
        }
      : null
  }

  /**
   * The member already has a hand going (maybe from the site, or a message
   * scrolled away): posts it again with its buttons. A hand left idle past
   * the casino's limit has stood by now, and then the new one is dealt.
   */
  function openHand(member: Member, trace: Trace): Promise<Play | null> {
    return findHand(member, trace, (round) => round.status === 'open')
  }

  async function deal(surface: Surface, member: Member, bet: string, key: string, trace: Trace) {
    const call = () =>
      casino.call<Play>('POST', '/api/blackjack/deal', {
        member,
        body: { bet },
        key,
        sink: trace,
      })
    try {
      await showHand(surface, await call(), member, 'deal', trace)
    } catch (error) {
      if (!(error instanceof CasinoError && error.code === 'round_open')) throw error
      const open = await openHand(member, trace)
      if (open) {
        trace.outcome = 'round_open'
        await showHand(surface, open, member, 'deal', trace, {
          note: 'You still have this hand going.',
          again: true,
        })
      } else {
        await showHand(surface, await call(), member, 'deal', trace)
      }
    }
  }

  async function moveClick(call: ButtonCall, action: ButtonAction & { kind: 'move' }) {
    const { interaction, clicker: member } = call
    const trace = call.trace(action.move)
    const click = new Click(interaction, trace, kit.deferAfterMs)
    if (busy.has(action.roundId)) {
      await click.ignore()
      return
    }
    busy.add(action.roundId)
    try {
      const play = await casino.call<Play>('POST', '/api/blackjack/move', {
        member,
        body: { move: action.move, roundId: action.roundId, steps: action.steps },
        key: `dc-${interaction.id}`,
        sink: trace,
      })
      await showHand(click.surface(), play, member, action.move, trace)
    } catch (error) {
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      if (['stale_move', 'no_round', 'round_closed'].includes(error.code)) {
        // The hand moved on (played on the site, clicked twice, or stood by
        // the table while idle): show it on this message as it is now.
        const now = await findHand(member, trace, (round) => round.id === action.roundId).catch(
          () => null,
        )
        if (now) {
          await showHand(click.surface(), now, member, 'deal', trace, { again: true })
          return
        }
        timings.add(trace.sample(await click.notice('That hand is over. Deal a new one.')))
        return
      }
      timings.add(trace.sample(await click.notice(refusalText(error, kit.settings()))))
    } finally {
      click.stopTimer()
      busy.delete(action.roundId)
    }
  }

  async function againClick(call: ButtonCall, action: ButtonAction & { kind: 'again' }) {
    const { interaction, clicker: member } = call
    const trace = call.trace('again')
    if (dealing.has(member.id)) {
      await interaction.deferUpdate()
      return
    }
    dealing.add(member.id)
    const before = interaction.message.components
      .map((component) => component.toJSON())
      .filter((json): json is APIContainerComponent => json.type === ComponentType.Container)
    // The old hand keeps its result and loses its button at once, while the
    // casino deals the next one, which then waits only for the slower of the two.
    const stripped = interaction.update(withoutButtons(before))
    stripped.catch(() => undefined)
    const { channel } = interaction
    kit.typeIfSlow(interaction.id, channel && 'sendTyping' in channel ? channel : null)
    let shownOn: Surface | null = null
    const surface: Surface = {
      async first(payload) {
        kit.stopTyping(interaction.id)
        const answered = await stripped.then(
          () => true,
          (error: unknown) => {
            console.error('[discord] could not answer a Deal again click', error)
            return false
          },
        )
        // Discord takes no answer to a click it has given up on, but the hand
        // is dealt: it goes up as a reply under the old one, which loses its
        // button by an ordinary edit.
        if (!answered) {
          void interaction.message.edit(withoutButtons(before)).catch(() => undefined)
        }
        shownOn = answered
          ? followUpSurface(interaction)
          : replySurface((shown) => interaction.message.reply({ ...shown, failIfNotExists: false }))
        return shownOn.first(payload)
      },
      next(payload) {
        if (!shownOn) throw new Error('No hand to edit yet')
        return shownOn.next(payload)
      },
    }
    try {
      await deal(surface, member, String(action.bet), `dc-${interaction.id}`, trace)
    } catch (error) {
      kit.stopTyping(interaction.id)
      await stripped.catch(() => undefined)
      if (!interaction.replied) throw error
      // No new hand to show: the old one gets its button back.
      await interaction
        .editReply({ flags: MessageFlags.IsComponentsV2, components: before })
        .catch(() => undefined)
      if (!(error instanceof CasinoError)) throw error
      trace.outcome = codeOf(error)
      const sent = await interaction
        .followUp({ content: refusalText(error, kit.settings()), flags: MessageFlags.Ephemeral })
        .catch(() => null)
      timings.add(trace.sample(sent?.createdTimestamp ?? Date.now()))
    } finally {
      kit.stopTyping(interaction.id)
      dealing.delete(member.id)
    }
  }

  return {
    commands: {
      async bj(call) {
        const { message, member, args, trace } = call
        if (!args) {
          const bj = call.called
          await kit.hint(
            message,
            `Type a bet after ${bj}, like ${bj} 100, ${bj} half or ${bj} all.`,
          )
          return
        }
        try {
          const surface = replySurface((payload) => kit.reply(message, payload))
          await deal(surface, member, args, `dc-${message.id}`, trace)
        } catch (error) {
          if (!(error instanceof CasinoError)) throw error
          trace.outcome = codeOf(error)
          timings.add(trace.sample(await kit.hint(message, refusalText(error, kit.settings()))))
        }
      },
    },
    buttons: {
      bj: {
        ownerOf: (parts) => parseButtonId(parts.join(':'))?.ownerId ?? null,
        notYours: (owner) =>
          `That is <@${owner}>’s hand. Deal your own with ${called(kit.settings(), 'bj')} 100.`,
        async run(call) {
          const action = parseButtonId(call.interaction.customId)
          if (!action) return void (await call.interaction.deferUpdate())
          if (action.kind === 'move') await moveClick(call, action)
          else await againClick(call, action)
        },
      },
    },
  }
}
