/**
 * The bot's settings, from its host's environment variables (Railway's
 * Variables tab, or a local .env for development). The token and the secret
 * are passwords: they live only there, never in the repo or in chat.
 *
 *   DISCORD_TOKEN        the bot's token, from the Discord developer portal
 *   BOT_API_SECRET       the same secret the deploy preview has in Netlify
 *   CASINO_URL           the deploy preview's address, such as https://deploy-preview-23--playanzul.netlify.app
 *   DISCORD_CHANNEL_ID   the one channel the bot plays in
 *   DISCORD_ROLE_ID      the role a member needs; everyone else is ignored
 */
import { SNOWFLAKE_PATTERN } from '../shared/features/discord.ts'

export interface BotConfig {
  token: string
  secret: string
  casinoUrl: string
  channelId: string
  roleId: string
}

export class ConfigError extends Error {
  readonly problems: string[]

  constructor(problems: string[]) {
    super(`The bot is not set up yet:\n- ${problems.join('\n- ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

export function readConfig(env: Record<string, string | undefined> = process.env): BotConfig {
  const problems: string[] = []
  const need = (name: string, what: string) => {
    const value = env[name]?.trim() ?? ''
    if (!value) problems.push(`${name} is missing: ${what}.`)
    return value
  }
  const token = need('DISCORD_TOKEN', "the bot's token from the Discord developer portal")
  const secret = need('BOT_API_SECRET', 'the same secret the deploy preview has in Netlify')
  const casinoUrl = need('CASINO_URL', "the deploy preview's address").replace(/\/+$/, '')
  const channelId = need('DISCORD_CHANNEL_ID', 'the id of the channel to play in')
  const roleId = need('DISCORD_ROLE_ID', 'the id of the role players need')

  if (secret && secret.length < 32) {
    problems.push('BOT_API_SECRET is too short: use 32 characters or more.')
  }
  if (casinoUrl && !/^https:\/\/[^/]+$|^http:\/\/localhost(:\d+)?$/.test(casinoUrl)) {
    problems.push(
      'CASINO_URL should be only the address, such as https://deploy-preview-23--playanzul.netlify.app.',
    )
  }
  for (const [name, value] of [
    ['DISCORD_CHANNEL_ID', channelId],
    ['DISCORD_ROLE_ID', roleId],
  ] as const) {
    if (value && !SNOWFLAKE_PATTERN.test(value)) {
      problems.push(`${name} should be a long number. Copy it with Developer Mode on.`)
    }
  }
  if (problems.length > 0) throw new ConfigError(problems)
  return { token, secret, casinoUrl, channelId, roleId }
}

/**
 * Why Discord would not let the bot in, in the developer portal's words: a
 * sign-in error, or the code Discord closed the connection with for good
 * (4004 a bad token, 4014 a privileged intent switched off). Never repeats
 * the token.
 */
export function signInProblem(problem: unknown): string {
  const intent =
    'Discord refused the Message Content intent. Turn it on in the developer portal (Bot > Privileged Gateway Intents > Message Content), save, then restart the bot.'
  const token =
    'Discord refused the token. In the developer portal, Bot > Reset Token, then paste the new token into DISCORD_TOKEN (the bot’s token, not the Client Secret under OAuth2).'
  if (problem === 4014) return intent
  if (problem === 4004) return token
  if (typeof problem === 'number')
    return `Discord closed the connection for good (code ${problem}).`
  const message = problem instanceof Error ? problem.message : String(problem)
  const code = (problem as { code?: unknown } | null)?.code
  if (/disallowed intents/i.test(message)) return intent
  if (code === 'TokenInvalid' || /authentication failed/i.test(message)) return token
  return `Could not sign in to Discord: ${message}`
}
