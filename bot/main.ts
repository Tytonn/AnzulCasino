/**
 * The Anzul Casino Discord bot (Tyton, Dec 1, 2026): the casino's games,
 * income, steals, the vault and the shop in one Discord channel, played
 * against a deploy preview's casino. Start it with `npm run bot`
 * (bot/README.md).
 *
 * It needs four gateway intents: Guilds, GuildMessages, GuildMessageTyping
 * (a member typing in the channel gets the casino's function started), and
 * Message Content (switched on in the developer portal), and only View
 * Channel, Send Messages and Read Message History in its channel. It never
 * deletes a member's message.
 */
import { ActivityType, Client, Events, GatewayIntentBits, type TextBasedChannel } from 'discord.js'

import type { TimingSample } from '../shared/features/discord.ts'
import { CONFIG } from '../shared/config.ts'
import { Casino, CasinoError } from './casino.ts'
import { called } from './commands.ts'
import { ConfigError, readConfig, signInProblem } from './config.ts'
import { BotEmojis } from './emojis.ts'
import { createHandlers, KEEP_WARM_EVERY_MS } from './handlers.ts'
import { TimingLog } from './timing.ts'

function settings() {
  try {
    return readConfig()
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message)
      process.exit(1)
    }
    throw error
  }
}

const config = settings()
const casino = new Casino({ url: config.casinoUrl, secret: config.secret })
const emojis = new BotEmojis()
const timings = new TimingLog(async (samples: TimingSample[]) => {
  await casino.call('POST', '/api/discord/timings', { member: null, body: { samples } })
})
const handlers = createHandlers({
  config,
  casino,
  emojis,
  timings,
  minBet: Number(CONFIG.min_bet.default),
})

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageTyping,
    GatewayIntentBits.MessageContent,
  ],
  // Nobody is ever pinged, not even by a reply.
  allowedMentions: { parse: [], repliedUser: false },
})

/**
 * Says in the log whether the casino takes the bot's requests, and which
 * season runs, and takes the casino's settings.
 */
async function checkCasino(): Promise<void> {
  try {
    const hello = await handlers.hello()
    const season = hello.season
      ? `${hello.season.name}, ending ${hello.season.endsAt}`
      : 'no season yet (the first player starts a test season)'
    console.info(`[casino] connected to ${config.casinoUrl} (${hello.deploy}): ${season}.`)
  } catch (error) {
    if (error instanceof CasinoError && (error.status === 0 || error.status >= 500)) {
      const what = error.status === 0 ? 'did not answer' : `answered ${error.status}`
      console.error(
        `[casino] ${config.casinoUrl} ${what}. Check CASINO_URL and that the preview is up; the bot tries again with each command.`,
      )
      return
    }
    console.error(
      `[casino] ${config.casinoUrl} refused the bot: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** Says in the log whether the channel and the role are what the settings say. */
async function checkDiscord(ready: Client<true>): Promise<void> {
  const channel = await ready.channels.fetch(config.channelId).catch(() => null)
  if (!channel || !channel.isTextBased() || channel.isDMBased()) {
    console.error(
      `[discord] cannot see channel ${config.channelId}. Check DISCORD_CHANNEL_ID and that the bot is in the server.`,
    )
    return
  }
  const guildChannel = channel as Extract<TextBasedChannel, { guild: unknown }>
  const needed = ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] as const
  const allowed = guildChannel.permissionsFor(ready.user)
  const missing = needed.filter((permission) => !allowed?.has(permission))
  if (missing.length > 0) {
    console.error(`[discord] the bot lacks ${missing.join(', ')} in #${guildChannel.name}.`)
  }
  const role = await guildChannel.guild.roles.fetch(config.roleId).catch(() => null)
  if (!role) {
    console.error(
      `[discord] no role ${config.roleId} in ${guildChannel.guild.name}. Check DISCORD_ROLE_ID.`,
    )
    return
  }
  console.info(
    `[discord] playing in #${guildChannel.name} for members with @${role.name} (${role.members.size} cached).`,
  )
  // Shown under the bot's name in the member list, so a player knows where to start.
  ready.user.setPresence({
    activities: [
      {
        type: ActivityType.Custom,
        name: 'Custom Status',
        state: `${called(handlers.settings(), 'bj')} 100 in #${guildChannel.name}`,
      },
    ],
  })
}

client.once(Events.ClientReady, async (ready) => {
  console.info(`[discord] signed in as ${ready.user.tag}.`)
  await checkDiscord(ready)
  await emojis.sync(ready.application).catch((error: unknown) => {
    console.error(
      '[emojis] could not load the emojis; cards, coins and numbers show as text',
      error,
    )
  })
})

client.on(Events.MessageCreate, (message) => {
  handlers
    .onMessage(message)
    .catch((error: unknown) => console.error('[bot] message failed', error))
})
client.on(Events.InteractionCreate, (interaction) => {
  handlers
    .onInteraction(interaction)
    .catch((error: unknown) => console.error('[bot] click failed', error))
})
client.on(Events.TypingStart, (typing) => {
  try {
    handlers.onTyping(typing)
  } catch (error) {
    console.error('[bot] typing failed', error)
  }
})
// Between games, the casino's function is kept from going cold (handlers.keepWarm).
setInterval(() => handlers.keepWarm(), KEEP_WARM_EVERY_MS).unref()
client.on(Events.Warn, (warning) => console.warn('[discord]', warning))
client.on(Events.Error, (error) => console.error('[discord]', error))
// A promise nobody waited on is logged, not fatal: one bad message must not end the night.
process.on('unhandledRejection', (error) => console.error('[bot] unhandled', error))

let stopping = false
/** Saves the timing log and signs off. A code other than 0 tells Railway to start the bot again. */
async function stop(why: string, exitCode = 0) {
  if (stopping) return
  stopping = true
  console.info(`[bot] ${why}: saving the timing log and signing off.`)
  await timings.flush()
  await client.destroy()
  process.exit(exitCode)
}
process.on('SIGTERM', () => void stop('SIGTERM'))
process.on('SIGINT', () => void stop('SIGINT'))

/** Discord will not have the bot: says what to fix in the developer portal, and stops. */
function refused(problem: unknown) {
  if (stopping) return
  console.error(`[discord] ${signInProblem(problem)}`)
  void stop('cannot play', 1)
}
// Only for a connection Discord will not take back, such as a reset token.
client.on(Events.ShardDisconnect, (event) => refused(event.code))

const commit = process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7)
console.info(`[bot] starting${commit ? ` at ${commit}` : ''}.`)
await checkCasino()
await client.login(config.token).catch(refused)
