/**
 * The test night's timing log (bot/timing.ts): each command or click timed
 * on Discord's clock from the event to the answer, the parts that add up to
 * it, and the batches the bot sends to the casino.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { describeSample, TimingLog, Trace } from '../../../bot/timing.ts'
import { DISCORD_EPOCH_MS, TimingSample } from '../../../shared/features/discord.ts'

/** A Discord id made at this Unix millisecond. */
const snowflake = (ms: number) => ((BigInt(ms) - BigInt(DISCORD_EPOCH_MS)) << 22n).toString()

const MADE = Date.parse('2026-12-01T21:00:00.000Z')

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('a trace', () => {
  it('times a command from Discord making it to Discord stamping the answer', () => {
    const trace = new Trace('command', 'bj', snowflake(MADE), MADE + 120)
    trace.record({ ms: 300, serverMs: 40, idleSeconds: 420 })
    trace.record({ ms: 250, serverMs: 35, idleSeconds: 0 })
    const sample = trace.sample(MADE + 900, MADE + 2900)
    expect(sample).toEqual({
      at: '2026-12-01T21:00:00.000Z',
      kind: 'command',
      name: 'bj',
      outcome: 'ok',
      totalMs: 900,
      gatewayMs: 120,
      apiMs: 550,
      serverMs: 75,
      apiCalls: 2,
      deferred: false,
      idleSeconds: 420,
      revealMs: 2000,
    })
    expect(TimingSample.parse(sample)).toEqual(sample)
  })

  it('leaves out what did not happen: no casino call, no reveal', () => {
    const trace = new Trace('button', 'again', snowflake(MADE), MADE + 80)
    trace.outcome = 'insufficient_funds'
    const sample = trace.sample(MADE + 400)
    expect(sample).toMatchObject({
      outcome: 'insufficient_funds',
      apiMs: null,
      serverMs: null,
      apiCalls: 0,
      idleSeconds: null,
      revealMs: null,
    })
    expect(TimingSample.safeParse(sample).success).toBe(true)
  })

  it('keeps a skewed clock inside what the casino accepts', () => {
    const trace = new Trace('command', 'bal', snowflake(MADE), MADE - 90_000)
    const sample = trace.sample(MADE - 5)
    expect(sample.totalMs).toBe(0)
    expect(sample.gatewayMs).toBe(-60_000)
    expect(TimingSample.safeParse(sample).success).toBe(true)
  })

  it('says in the log where the time went, and when the casino had been idle', () => {
    const trace = new Trace('button', 'stand', snowflake(MADE), MADE + 100)
    trace.record({ ms: 1700, serverMs: 1500, idleSeconds: 400 })
    trace.deferred = true
    expect(describeSample(trace.sample(MADE + 1900, MADE + 3300))).toBe(
      '[timing] button stand ok · 1900 ms (Discord to bot 100 ms, casino 1700 ms over 1 call, 1500 ms in the functions, deferred, dealer reveal 1400 ms more) · first after 6 idle minutes',
    )
  })
})

describe('the log', () => {
  const sample = (n: number) =>
    new Trace('command', 'work', snowflake(MADE + n), MADE + n).sample(MADE + n + 500)

  it('sends what it has collected a while after the first sample', async () => {
    const sent: number[] = []
    const log = new TimingLog(async (batch) => void sent.push(batch.length), 20)
    log.add(sample(1))
    log.add(sample(2))
    expect(sent).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(sent).toEqual([2])
  })

  it('sends at once when a batch is full, and in batches of 100 when flushed', async () => {
    const sent: number[] = []
    const log = new TimingLog(async (batch) => void sent.push(batch.length), 60_000)
    for (let n = 0; n < 100; n++) log.add(sample(n))
    await log.flush()
    expect(sent).toEqual([100])
    for (let n = 0; n < 99; n++) log.add(sample(n))
    await log.flush()
    expect(sent).toEqual([100, 99])
  })

  /** A log whose sends each wait until the test lets them through, in order. */
  function gatedLog() {
    const sent: number[] = []
    const gates: (() => void)[] = []
    const log = new TimingLog(async (batch) => {
      await new Promise<void>((resolve) => gates.push(resolve))
      sent.push(batch.length)
    }, 60_000)
    return { log, sent, gates }
  }

  it('keeps samples that come in during a send for the next batch, not a call of their own', async () => {
    const { log, sent, gates } = gatedLog()
    // The 100th sample sends a full batch at once; two more come in while it is on its way.
    for (let n = 0; n < 102; n++) log.add(sample(n))
    await vi.waitFor(() => expect(gates).toHaveLength(1))
    gates[0]!()
    await vi.waitFor(() => expect(sent).toEqual([100]))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(gates).toHaveLength(1)
    // They go with the next batch.
    const last = log.flush()
    await vi.waitFor(() => expect(gates).toHaveLength(2))
    gates[1]!()
    await last
    expect(sent).toEqual([100, 2])
  })

  it('sends one batch at a time, and a flush on the way out waits for the send under way', async () => {
    const { log, sent, gates } = gatedLog()
    for (let n = 0; n < 102; n++) log.add(sample(n))
    let done = false
    const last = log.flush().then(() => {
      done = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(gates).toHaveLength(1)
    gates[0]!()
    await vi.waitFor(() => expect(gates).toHaveLength(2))
    expect(done).toBe(false)
    gates[1]!()
    await last
    expect(sent).toEqual([100, 2])
  })

  it('logs and drops a batch the casino refuses, and sends the next one', async () => {
    let calls = 0
    const sent: number[] = []
    const log = new TimingLog(async (batch) => {
      calls++
      if (calls === 1) throw new Error('casino down')
      sent.push(batch.length)
    }, 60_000)
    // The 100th sample sends a full batch at once, and the casino refuses it.
    for (let n = 0; n < 150; n++) log.add(sample(n))
    await log.flush()
    expect(sent).toEqual([50])
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        '[timing] could not save 100 samples',
        expect.any(Error),
      ),
    )
  })
})
