/**
 * The test night's timing log (Tyton, Dec 1, 2026): the bot sends each
 * command's and click's timing in batches (shared/features/discord.ts,
 * TimingSample), and the summary gives the typical and slowest answers,
 * each command's, and every command that came after the database had time
 * to fall asleep.
 */
import { type SQL, sql } from 'drizzle-orm'

import { discordTimings } from '../../../db/schema/discord.ts'
import {
  COLD_AFTER_SECONDS,
  type TimingKind,
  type TimingSample,
  type TimingStats,
  type TimingSummary,
} from '../../../shared/features/discord.ts'
import { db, rows } from '../../lib/db.ts'

export async function saveTimings(samples: readonly TimingSample[]): Promise<number> {
  if (samples.length === 0) return 0
  await db()
    .insert(discordTimings)
    .values(samples.map((sample) => ({ ...sample, at: new Date(sample.at) })))
  return samples.length
}

interface StatsRow {
  count: number
  p50: number | null
  p90: number | null
  max: number | null
}

const STATS = sql`count(*)::int as count,
  percentile_disc(0.5) within group (order by total_ms) as p50,
  percentile_disc(0.9) within group (order by total_ms) as p90,
  max(total_ms) as max`

function stats(row: StatsRow | undefined): TimingStats {
  return {
    count: Number(row?.count ?? 0),
    p50: row?.p50 ?? null,
    p90: row?.p90 ?? null,
    max: row?.max ?? null,
  }
}

interface SampleRow {
  at: Date
  name: string
  outcome: string
  total_ms: number
  gateway_ms: number | null
  api_ms: number | null
  server_ms: number | null
  api_calls: number
  deferred: boolean
  idle_seconds: number | null
  reveal_ms: number | null
}

function sample(row: SampleRow): Omit<TimingSample, 'kind'> {
  return {
    at: new Date(row.at).toISOString(),
    name: row.name,
    outcome: row.outcome,
    totalMs: row.total_ms,
    gatewayMs: row.gateway_ms,
    apiMs: row.api_ms,
    serverMs: row.server_ms,
    apiCalls: Number(row.api_calls),
    deferred: row.deferred,
    idleSeconds: row.idle_seconds,
    revealMs: row.reveal_ms,
  }
}

const SAMPLE_COLUMNS = sql`at, name, outcome, total_ms, gateway_ms, api_ms, server_ms, api_calls,
  deferred, idle_seconds, reveal_ms`

/** The log since `since` (all of it when null). */
export async function timingSummary(since: Date | null): Promise<TimingSummary> {
  const from: SQL = since ? sql`at >= ${since}` : sql`true`
  const executor = db()
  const [all] = await rows<StatsRow & { first: Date | null; last: Date | null }>(
    executor,
    sql`select ${STATS}, min(at) as first, max(at) as last from discord_timings where ${from}`,
  )
  const [warm] = await rows<StatsRow>(
    executor,
    sql`select ${STATS} from discord_timings
        where ${from} and idle_seconds < ${COLD_AFTER_SECONDS}`,
  )
  const byName = await rows<
    StatsRow & { kind: TimingKind; name: string; api_p50: number | null; server_p50: number | null }
  >(
    executor,
    sql`select kind, name, ${STATS},
          percentile_disc(0.5) within group (order by api_ms) as api_p50,
          percentile_disc(0.5) within group (order by server_ms) as server_p50
        from discord_timings where ${from}
        group by kind, name order by kind, count(*) desc`,
  )
  const cold = await rows<SampleRow>(
    executor,
    sql`select ${SAMPLE_COLUMNS} from discord_timings
        where ${from} and idle_seconds >= ${COLD_AFTER_SECONDS} order by at`,
  )
  const slowest = await rows<SampleRow>(
    executor,
    sql`select ${SAMPLE_COLUMNS} from discord_timings
        where ${from} order by total_ms desc limit 10`,
  )
  const outcomes = await rows<{ outcome: string; count: number }>(
    executor,
    sql`select outcome, count(*)::int as count from discord_timings
        where ${from} and outcome <> 'ok' group by outcome order by count(*) desc`,
  )
  return {
    from: all?.first ? new Date(all.first).toISOString() : null,
    to: all?.last ? new Date(all.last).toISOString() : null,
    all: stats(all),
    warm: stats(warm),
    byName: byName.map((row) => ({
      kind: row.kind,
      name: row.name,
      ...stats(row),
      apiP50: row.api_p50,
      serverP50: row.server_p50,
    })),
    cold: cold.map(sample),
    slowest: slowest.map(sample),
    outcomes: Object.fromEntries(outcomes.map((row) => [row.outcome, Number(row.count)])),
  }
}
