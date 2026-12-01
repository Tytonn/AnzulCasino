/**
 * The Discord bot prototype's API: its setup check, its players, .bal, its
 * timing log, and the game routes it plays, so one warm function answers
 * every call the bot makes. The routes live in server/features/discord/api.ts.
 *
 * On Netlify this ships as one bundled file (scripts/discord/bundle-function.ts),
 * which starts in about a second where nft's 500 files take about four.
 */
import type { Config } from '@netlify/functions'

import { discordApi } from '../../server/features/discord/api.ts'

export default discordApi

export const config: Config = {
  path: ['/api/discord/*'],
}
