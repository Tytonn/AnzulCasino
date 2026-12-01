/**
 * The timing log Tyton asked for (Dec 1, 2026): how long each command and
 * button click takes, from Discord making the message or the click to
 * Discord stamping the reply or edit that answers it. Both ends are on
 * Discord's clock: the start from the message's or the click's id, the end
 * from the reply's id or the edit's timestamp.
 *
 * Each answer prints one line in the bot's log and goes to the casino in
 * batches (POST /api/discord/timings), a few seconds after the command, while
 * the database is awake anyway. GET /api/discord/timings sums them up.
 */
import {
  COLD_AFTER_SECONDS,
  type DiscordJoined,
  snowflakeTime,
  type TimingKind,
  type TimingSample,
} from '../shared/features/discord.ts'
import type { CallRecord, CallSink } from './casino.ts'

const clamp = (ms: number) => Math.max(0, Math.min(600_000, Math.round(ms)))

/** One command or click on its way to an answer. */
export class Trace implements CallSink {
  readonly kind: TimingKind
  readonly name: string
  /** When Discord made the message or the click. */
  readonly createdAt: number
  /** When the bot got it, by its own clock. */
  readonly receivedAt: number
  apiMs = 0
  serverMs: number | null = null
  apiCalls = 0
  idleSeconds: number | null = null
  deferred = false
  outcome = 'ok'
  /** Set by the router: what to do when the casino takes a new member in on this command's way. */
  joined?: (joined: DiscordJoined) => void

  constructor(kind: TimingKind, name: string, eventId: string, receivedAt = Date.now()) {
    this.kind = kind
    this.name = name
    this.createdAt = snowflakeTime(eventId)
    this.receivedAt = receivedAt
  }

  record(call: CallRecord): void {
    if (this.apiCalls === 0) this.idleSeconds = call.idleSeconds
    this.apiCalls++
    this.apiMs += call.ms
    if (call.serverMs !== null) this.serverMs = (this.serverMs ?? 0) + call.serverMs
  }

  /**
   * The sample, once answered. `answeredAt` is Discord's stamp on the answer;
   * `lastAt`, its stamp on the last picture of a dealer reveal.
   */
  sample(answeredAt: number, lastAt: number | null = null): TimingSample {
    return {
      at: new Date(this.createdAt).toISOString(),
      kind: this.kind,
      name: this.name,
      outcome: this.outcome.slice(0, 40),
      totalMs: clamp(answeredAt - this.createdAt),
      gatewayMs: Math.max(-60_000, Math.min(600_000, Math.round(this.receivedAt - this.createdAt))),
      apiMs: this.apiCalls > 0 ? clamp(this.apiMs) : null,
      serverMs: this.serverMs === null ? null : clamp(this.serverMs),
      apiCalls: Math.min(20, this.apiCalls),
      deferred: this.deferred,
      idleSeconds: this.idleSeconds,
      revealMs: lastAt === null ? null : clamp(lastAt - answeredAt),
    }
  }
}

/** One line for the bot's log. */
export function describeSample(sample: TimingSample): string {
  const parts = [`Discord to bot ${sample.gatewayMs} ms`]
  if (sample.apiMs !== null) {
    const inside = sample.serverMs === null ? '' : `, ${sample.serverMs} ms in the functions`
    parts.push(
      `casino ${sample.apiMs} ms over ${sample.apiCalls} call${sample.apiCalls === 1 ? '' : 's'}${inside}`,
    )
  }
  if (sample.deferred) parts.push('deferred')
  if (sample.revealMs !== null) parts.push(`dealer reveal ${sample.revealMs} ms more`)
  const idle =
    sample.idleSeconds !== null && sample.idleSeconds >= COLD_AFTER_SECONDS
      ? ` · first after ${Math.floor(sample.idleSeconds / 60)} idle minutes`
      : ''
  return `[timing] ${sample.kind} ${sample.name} ${sample.outcome} · ${sample.totalMs} ms (${parts.join(', ')})${idle}`
}

/**
 * How long the first sample of a batch waits for others before they go to
 * the casino together. A minute keeps a busy night to about one call a
 * minute for the log, while the database is awake from the commands it
 * times; whatever waits goes when the bot stops (bot/main.ts).
 */
export const TIMING_BATCH_MS = 60_000

/** The most samples one call carries (TimingBatch); a batch this full goes at once. */
export const TIMING_BATCH_SIZE = 100

/** Collects samples and sends them in batches: a minute after the first, or a hundred at once. */
export class TimingLog {
  private pending: TimingSample[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly send: (samples: TimingSample[]) => Promise<void>
  private readonly delayMs: number
  /** The sends under way, one after another, so a flush on the way out waits for them all. */
  private sending: Promise<void> = Promise.resolve()

  constructor(send: (samples: TimingSample[]) => Promise<void>, delayMs = TIMING_BATCH_MS) {
    this.send = send
    this.delayMs = delayMs
  }

  add(sample: TimingSample): void {
    console.info(describeSample(sample))
    this.pending.push(sample)
    if (this.pending.length >= TIMING_BATCH_SIZE) void this.flush()
    else this.timer ??= setTimeout(() => void this.flush(), this.delayMs)
  }

  /**
   * Sends the samples waiting now, a hundred to a call, after any send
   * still under way. Samples that come in meanwhile wait for the next batch
   * rather than going in a call of their own. A batch the casino refuses is
   * logged and dropped.
   */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const waiting = this.pending.splice(0)
    this.sending = this.sending.then(async () => {
      for (let at = 0; at < waiting.length; at += TIMING_BATCH_SIZE) {
        const batch = waiting.slice(at, at + TIMING_BATCH_SIZE)
        try {
          await this.send(batch)
        } catch (error) {
          console.error(`[timing] could not save ${batch.length} samples`, error)
        }
      }
    })
    return this.sending
  }
}
