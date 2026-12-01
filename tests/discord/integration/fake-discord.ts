/**
 * A stand-in for the Discord the bot sees: just enough of discord.js for
 * bot/handlers.ts. Members have roles, typed messages get replies, and
 * button clicks and forms follow Discord's rules for answering: one answer
 * to a click (an update, a reply, a form, or a deferral), then only edits
 * and follow-ups. It keeps everything the bot posts, so a test reads the
 * channel as a member would, and it throws if the bot deletes a member's
 * message.
 */
import type { Interaction, Message, Typing } from 'discord.js'
import { ComponentType, MessageFlags } from 'discord.js'

import { DISCORD_EPOCH_MS } from '../../../shared/features/discord.ts'

let sequence = 0

/** A new Discord id, made now. */
export function snowflake(at = Date.now()): string {
  sequence = (sequence + 1) % 4096
  return ((BigInt(at - DISCORD_EPOCH_MS) << 22n) | BigInt(sequence)).toString()
}

export interface Person {
  id: string
  username: string
  displayName: string
  roles: string[]
}

/** What a message shows: Components V2, or plain words. */
interface Shown {
  flags?: number
  components?: any[]
  content?: string
}

function shownFrom(options: any): Shown {
  const { flags, components, content } = options as Shown
  return structuredClone({
    ...(flags === undefined ? {} : { flags }),
    ...(components === undefined ? {} : { components }),
    ...(content === undefined ? {} : { content }),
  })
}

const isEphemeral = (options: any) =>
  typeof options.flags === 'number' && (options.flags & MessageFlags.Ephemeral) !== 0

/** A message the bot posted, as the channel shows it. */
export class Posted {
  readonly id = snowflake()
  readonly createdTimestamp = Date.now()
  editedTimestamp: number | null = null
  deleted = false
  /** Every version of it, the first post included. */
  readonly versions: Shown[] = []
  readonly channel: Channel
  /** Only this member sees it. */
  readonly onlyFor: string | null
  /** The member's message it answers. */
  readonly replyTo: string | null

  constructor(channel: Channel, shown: Shown, onlyFor: string | null, replyTo: string | null) {
    this.channel = channel
    this.onlyFor = onlyFor
    this.replyTo = replyTo
    this.versions.push(shown)
  }

  get shown(): Shown {
    return this.versions.at(-1) ?? {}
  }

  async edit(options: any): Promise<this> {
    if (this.deleted) throw new Error('Unknown Message')
    this.versions.push({ ...this.shown, ...shownFrom(options) })
    this.editedTimestamp = Date.now()
    return this
  }

  async delete(): Promise<void> {
    this.deleted = true
  }

  /** The bot replies to its own message (a hand posted under another). */
  async reply(options: any): Promise<Posted> {
    return this.channel.post(options, null, this.id)
  }

  /** The top-level components as discord.js hands them to the bot. */
  get components() {
    return (this.shown.components ?? []).map((json) => ({ toJSON: () => structuredClone(json) }))
  }

  /** All the words on it, one text block a line. */
  get text(): string {
    return textOf(this.shown)
  }

  get buttons(): any[] {
    return buttonsOf(this.shown)
  }

  button(label: string): any {
    const found = this.buttons.find((b) => b.label === label || b.label.startsWith(`${label} `))
    if (!found) throw new Error(`No ${label} button on: ${this.text}`)
    return found
  }
}

export function textOf(shown: Shown): string {
  const parts: string[] = shown.content ? [shown.content] : []
  const walk = (c: any) => {
    if (c.type === ComponentType.TextDisplay) parts.push(c.content)
    for (const child of c.components ?? []) walk(child)
  }
  for (const c of shown.components ?? []) walk(c)
  return parts.join('\n')
}

export function buttonsOf(shown: Shown): any[] {
  const found: any[] = []
  const walk = (c: any) => {
    if (c.type === ComponentType.Button) found.push(c)
    for (const child of c.components ?? []) walk(child)
  }
  for (const c of shown.components ?? []) walk(c)
  return found
}

export class Channel {
  readonly id: string
  readonly posts: Posted[] = []
  /** What happened here, in order: a message posted, or the bot showing it is typing. */
  readonly events: ('post' | 'typing')[] = []

  constructor(id: string) {
    this.id = id
  }

  /** The bot shows it is typing here. */
  async sendTyping(): Promise<void> {
    this.events.push('typing')
  }

  isSendable() {
    return true
  }

  /** The bot posts a message of its own here, answering nobody. */
  async send(options: any): Promise<Posted> {
    return this.post(options)
  }

  post(options: any, onlyFor: string | null = null, replyTo: string | null = null): Posted {
    const posted = new Posted(this, shownFrom(options), onlyFor, replyTo)
    this.posts.push(posted)
    this.events.push('post')
    return posted
  }

  /** What everyone in the channel sees now, oldest first. */
  get visible(): Posted[] {
    return this.posts.filter((p) => !p.deleted && !p.onlyFor)
  }

  /** What only this member was shown. */
  whispersTo(person: Person): Posted[] {
    return this.posts.filter((p) => p.onlyFor === person.id)
  }

  get last(): Posted {
    const last = this.visible.at(-1)
    if (!last) throw new Error('Nothing posted')
    return last
  }

  /** A member types a message here. */
  type(person: Person, content: string, options: { bot?: boolean } = {}): Message {
    const id = snowflake()
    const member = guildMember(person)
    return {
      id,
      content,
      channelId: this.id,
      channel: this,
      author: { id: person.id, username: person.username, bot: options.bot ?? false },
      member,
      inGuild: () => true,
      guild: { members: { fetch: async () => member } },
      reply: async (options: any) => this.post(options, null, id),
      delete: async () => {
        throw new Error('The bot must never delete a member’s message')
      },
    } as unknown as Message
  }

  /** A member starts typing here. */
  startTyping(person: Person): Typing {
    return {
      channel: this,
      inGuild: () => true,
      member: guildMember(person),
      user: { id: person.id },
    } as unknown as Typing
  }

  /** A member presses a button on a message here. */
  click(person: Person, message: Posted, button: any): FakeClick {
    return new FakeClick(this, person, message, button.custom_id as string)
  }

  /** A member fills in the form a click opened, and sends it. */
  submit(click: FakeClick, values: Record<string, string>): FakeSubmit {
    if (!click.modal) throw new Error('That click opened no form')
    return new FakeSubmit(this, click.person, click.message, click.modal.custom_id, values)
  }
}

function guildMember(person: Person) {
  return {
    id: person.id,
    displayName: person.displayName,
    user: { id: person.id, username: person.username, globalName: null },
    roles: { cache: new Map(person.roles.map((role) => [role, { id: role }])) },
  }
}

/** A button click, held to Discord's rules for answering it. */
export class FakeClick {
  readonly id = snowflake()
  readonly createdAt = Date.now()
  readonly customId: string
  readonly channel: Channel
  readonly person: Person
  readonly message: Posted
  deferred = false
  replied = false
  /** How the bot answered, in order. */
  readonly answers: string[] = []
  /** Milliseconds from the click to its first answer. */
  firstAnswerMs: number | null = null
  /** Discord gave up waiting for an answer (after its 3 seconds), and refuses one now. */
  expired = false
  /** Discord holds an update to the message until this settles: a slow round trip. */
  holdUpdate: (() => Promise<void>) | null = null
  /** The form the bot opened, as it sent it. */
  modal: any = null
  /** The message a deferred reply stands for, until the bot edits it. */
  private deferredReply: Posted | null = null

  constructor(channel: Channel, person: Person, message: Posted, customId: string) {
    this.channel = channel
    this.person = person
    this.message = message
    this.customId = customId
  }

  get interaction(): Interaction {
    return this as unknown as Interaction
  }

  isButton() {
    return true
  }

  isModalSubmit() {
    return false
  }

  get channelId() {
    return this.channel.id
  }

  get user() {
    return { id: this.person.id, username: this.person.username, globalName: null }
  }

  get member() {
    return guildMember(this.person)
  }

  private first(kind: string) {
    if (this.expired) throw new Error(`${kind}: Unknown interaction`)
    if (this.deferred || this.replied) throw new Error(`${kind}: the click was already answered`)
    this.answers.push(kind)
    this.firstAnswerMs = Date.now() - this.createdAt
  }

  private later(kind: string) {
    if (!this.deferred && !this.replied) throw new Error(`${kind}: the click was not answered yet`)
    this.answers.push(kind)
  }

  async update(options: any) {
    this.first('update')
    if (this.holdUpdate) await this.holdUpdate()
    await this.message.edit(options)
    this.replied = true
    return { resource: { message: { editedTimestamp: this.message.editedTimestamp } } }
  }

  async deferUpdate() {
    this.first('deferUpdate')
    this.deferred = true
    return {}
  }

  /** "The bot is thinking…", for everyone or only the member. */
  async deferReply(options: any = {}) {
    this.first(isEphemeral(options) ? 'deferReply (only them)' : 'deferReply')
    this.deferredReply = this.channel.post(
      { content: 'thinking…' },
      isEphemeral(options) ? this.person.id : null,
    )
    this.deferred = true
    return {}
  }

  async showModal(modal: any) {
    this.first('showModal')
    this.modal = structuredClone(modal)
  }

  async reply(options: any) {
    this.first(isEphemeral(options) ? 'reply (only them)' : 'reply')
    const posted = this.channel.post(options, isEphemeral(options) ? this.person.id : null)
    this.replied = true
    return { resource: { message: { createdTimestamp: posted.createdTimestamp } } }
  }

  async editReply(options: any) {
    this.later('editReply')
    const target: Posted = options.message ?? this.deferredReply ?? this.message
    await target.edit(options)
    this.replied = true
    return target
  }

  async followUp(options: any) {
    this.later(isEphemeral(options) ? 'followUp (only them)' : 'followUp')
    this.replied = true
    return this.channel.post(options, isEphemeral(options) ? this.person.id : null)
  }
}

/** A form a member sent: the click's rules, with what they typed in it. */
export class FakeSubmit extends FakeClick {
  readonly fields: { getTextInputValue(id: string): string }

  constructor(
    channel: Channel,
    person: Person,
    message: Posted,
    customId: string,
    values: Record<string, string>,
  ) {
    super(channel, person, message, customId)
    this.fields = {
      getTextInputValue: (id: string) => {
        const value = values[id]
        if (value === undefined) throw new Error(`No field ${id} on the form`)
        return value
      },
    }
  }

  override isButton() {
    return false
  }

  override isModalSubmit() {
    return true
  }
}
