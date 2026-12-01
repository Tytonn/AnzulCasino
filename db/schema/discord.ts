/**
 * The Discord bot prototype's table (Tyton, Dec 1, 2026). A player's
 * Discord id lives on `users.discord_id`; this lane keeps only the timing
 * log of the test night, one row per command or button click the bot
 * answered (shared/features/discord.ts, TimingSample).
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core'

import { TIMING_KINDS } from '../../shared/features/discord.ts'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const bigId = (name: string) => bigint(name, { mode: 'number' })

export const discordTimings = pgTable(
  'discord_timings',
  {
    id: bigId('id').primaryKey().generatedAlwaysAsIdentity(),
    /** When Discord made the message or the click. */
    at: ts('at').notNull(),
    kind: text('kind', { enum: TIMING_KINDS }).notNull(),
    name: text('name').notNull(),
    outcome: text('outcome').notNull(),
    totalMs: integer('total_ms').notNull(),
    gatewayMs: integer('gateway_ms'),
    apiMs: integer('api_ms'),
    serverMs: integer('server_ms'),
    apiCalls: smallint('api_calls').notNull(),
    deferred: boolean('deferred').notNull(),
    idleSeconds: integer('idle_seconds'),
    revealMs: integer('reveal_ms'),
    savedAt: ts('saved_at').notNull().defaultNow(),
  },
  (t) => [
    index('discord_timings_at_idx').on(t.at),
    check(
      'discord_timings_kind_check',
      sql`${t.kind} in (${sql.raw(TIMING_KINDS.map((k) => `'${k}'`).join(', '))})`,
    ),
    check('discord_timings_total_check', sql`${t.totalMs} >= 0`),
  ],
)
