/**
 * TEMPORARY (Dec 1, 2026): loads everything the Discord function loads but
 * answers without touching it, to time what loading the code costs on a
 * cold start. Removed before the test night.
 */
import type { Context } from '@netlify/functions'

import { discordApi } from '../../server/features/discord/api.ts'

export default async (req: Request, context: Context) => {
  // Never true; keeps the import from being dropped by the bundler.
  if (req.headers.get('x-probe-real') === 'yes-really') return discordApi(req, context)
  return new Response('heavy', { headers: { 'cache-control': 'no-store' } })
}

export const config = { path: ['/api/discord-probe/heavy'] }
