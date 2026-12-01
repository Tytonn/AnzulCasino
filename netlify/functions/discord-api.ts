/**
 * The Discord bot prototype's API: its setup check, its players, .bal and
 * its timing log. The bot plays the games through their own functions. The
 * routes live in server/features/discord/api.ts.
 */
import type { Config } from '@netlify/functions'

import { discordApi } from '../../server/features/discord/api.ts'

export default discordApi

export const config: Config = {
  path: ['/api/discord/*'],
}
