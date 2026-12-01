/**
 * Draws the Discord bot's coin and roulette emojis (bot/emojis.ts) into
 * bot/assets/coins/, pockets/, marks/ and motion/: the coin's two faces and
 * the coin spinning edge on, a ball for each of roulette's 37 numbers, the
 * wheel at rest for roulette's heading, and two that move: the coin turning
 * over in the air and the ball running round the wheel. Each is 128x128 with
 * a clear background, the size Discord takes for an emoji: a PNG, or a
 * looping GIF for the two that move. Run it again only when the art changes,
 * then raise the set's COIN_, POCKET_, MARK_ or MOTION_ART_VERSION so the
 * bot swaps its emojis.
 *
 *   node scripts/discord/game-emojis.ts                  every set
 *   node scripts/discord/game-emojis.ts marks motion     only the named sets
 *
 * The GIFs are put together by ffmpeg, which has to be on the PATH.
 *
 * The art follows the site's (src/games/coinflip/Coin.tsx and
 * src/games/roulette/NumberChip.tsx): a silver coin with the crown for heads
 * and the star for tails, and the number on a ball of its pocket's color
 * with a darker rim. The colors and shapes are read from the site's own
 * files, so the two cannot drift apart. Numbers are set in Inter Black, as
 * installed where this was run.
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { chromium } from '@playwright/test'

import {
  ALL_POCKETS,
  ART,
  COIN_FACES,
  type CoinFace,
  type Motion,
  MOTIONS,
} from '../../bot/emojis.ts'
import { pocketColor, POCKETS, WHEEL_ORDER } from '../../shared/games/roulette.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const SIZE = 128

/** A value from one of the site's files, so the art cannot drift from the site's. */
async function fromSite(file: string, pattern: RegExp): Promise<string> {
  const source = await readFile(join(ROOT, file), 'utf8')
  const found = pattern.exec(source)?.[1]
  if (!found) throw new Error(`Could not find ${pattern} in ${file}`)
  return found
}

const color = (file: string, name: string) =>
  fromSite(file, new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))

// ---------------------------------------------------------------- the coin

const COIN_CSS = 'src/theme/games/coinflip.css'
const COIN = await color(COIN_CSS, 'coin')
const COIN_SHINE = await color(COIN_CSS, 'coin-shine')
const COIN_EDGE = await color(COIN_CSS, 'coin-edge')
const COIN_INK = await color(COIN_CSS, 'coin-ink')

const ICONS = 'src/kit/icons.tsx'
const FACE_ICON: Record<'heads' | 'tails', string> = {
  heads: await fromSite(ICONS, /CrownIcon = svg\(\s*<path d="([^"]+)"/),
  tails: await fromSite(ICONS, /StarIcon = svg\(\s*<path d="([^"]+)"/),
}

/** The coin's metal: a light from the upper left, darker toward the rim, as on the site. */
const COIN_DEFS = `
  <radialGradient id="metal" cx="0.34" cy="0.28" r="0.8">
    <stop offset="0" stop-color="${COIN_SHINE}"/>
    <stop offset="0.42" stop-color="${COIN}"/>
    <stop offset="1" stop-color="color-mix(in oklab, ${COIN} 70%, ${COIN_EDGE})"/>
  </radialGradient>`

function coinFace(face: 'heads' | 'tails'): string {
  return `
    <defs>${COIN_DEFS}</defs>${coinFaceBody(face)}`
}

/** A face of the coin without its gradient, which the drawing defines once. */
function coinFaceBody(face: 'heads' | 'tails'): string {
  const r = 61
  // The face's mark as large as the rim allows: an emoji shows at about 22 pixels.
  const icon = 70
  return `
    <circle cx="64" cy="64" r="${r}" fill="url(#metal)"/>
    <circle cx="64" cy="64" r="${r - 3.5}" fill="none" stroke="${COIN_EDGE}" stroke-width="7"/>
    <circle cx="64" cy="64" r="${r - 8.5}" fill="none" stroke="${COIN_SHINE}" stroke-opacity="0.7" stroke-width="3"/>
    <path d="${FACE_ICON[face]}" fill="${COIN_INK}"
      transform="translate(${64 - icon / 2} ${64 - icon / 2}) scale(${icon / 24})"/>`
}

/** The coin's rim, lit from the left as its face is. */
const RIM_DEF = `
      <linearGradient id="rim" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${COIN_EDGE}"/>
        <stop offset="0.45" stop-color="${COIN_SHINE}"/>
        <stop offset="1" stop-color="${COIN_EDGE}"/>
      </linearGradient>`

/** The coin in the air: edge on, its rim catching the light, with the swish of its turn. */
function coinEdge(): string {
  return `
    <defs>
      ${COIN_DEFS}
      ${RIM_DEF}
    </defs>
    <path d="M30 26 Q14 64 30 102" fill="none" stroke="${COIN}" stroke-opacity="0.55" stroke-width="7" stroke-linecap="round"/>
    <path d="M98 26 Q114 64 98 102" fill="none" stroke="${COIN}" stroke-opacity="0.55" stroke-width="7" stroke-linecap="round"/>
    <ellipse cx="68" cy="64" rx="17" ry="58" fill="${COIN_EDGE}"/>
    <ellipse cx="60" cy="64" rx="17" ry="58" fill="url(#rim)"/>
    <ellipse cx="60" cy="64" rx="12" ry="52" fill="url(#metal)"/>`
}

function coinSvg(face: CoinFace): string {
  return face === 'edge' ? coinEdge() : coinFace(face)
}

// ---------------------------------------------------------------- the roulette balls

const ROULETTE_CSS = 'src/theme/games/roulette.css'
const POCKET = {
  red: await color(ROULETTE_CSS, 'roulette-red'),
  black: await color(ROULETTE_CSS, 'roulette-black'),
  green: await color(ROULETTE_CSS, 'roulette-green'),
}
const POCKET_DEEP = {
  red: await color(ROULETTE_CSS, 'roulette-red-deep'),
  black: await color(ROULETTE_CSS, 'roulette-black-deep'),
  green: await color(ROULETTE_CSS, 'roulette-green-deep'),
}
const DIGIT = await color(ROULETTE_CSS, 'roulette-digit')
/** A light rim so a black ball keeps its shape on Discord's dark theme. */
const LINE = 'rgb(233 236 243 / 0.35)'

function ballSvg(key: string): string {
  const n = Number(key)
  const pocket = pocketColor(n)
  const wide = key.length > 1
  return `
    <defs>
      <radialGradient id="ball" cx="0.5" cy="0.4" r="0.62">
        <stop offset="0.55" stop-color="${POCKET[pocket]}"/>
        <stop offset="1" stop-color="${POCKET_DEEP[pocket]}"/>
      </radialGradient>
      <filter id="lift" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#000" flood-opacity="0.45"/>
      </filter>
    </defs>
    <circle cx="64" cy="64" r="61" fill="${LINE}"/>
    <circle cx="64" cy="64" r="59" fill="url(#ball)"/>
    <circle cx="64" cy="64" r="56" fill="none" stroke="${POCKET_DEEP[pocket]}" stroke-width="6"/>
    <text x="64" y="${wide ? 85 : 88}" text-anchor="middle" fill="${DIGIT}" filter="url(#lift)"
      font-family="Inter" font-weight="900" font-size="${wide ? 64 : 72}"
      letter-spacing="${wide ? -4 : 0}">${n}</text>`
}

// ---------------------------------------------------------------- in motion

/** A looping picture, drawn frame by frame. */
interface Loop {
  frames: number
  /** Each frame's time, in hundredths of a second (a GIF's unit). */
  delay: number
  frame(i: number): string
}

/** The coin's thickness, seen edge on. */
const COIN_THICK = 9

/**
 * The coin turning over in the air, heads, edge, tails, edge, about twice a
 * second: its face squashed as it turns, its rim showing on the side that
 * turns away, darker the further it has turned from the light.
 */
const FLIP: Loop = {
  frames: 16,
  delay: 3,
  frame(i) {
    // The loop starts mid-turn: where Discord shows only the first frame, the
    // coin is plainly in the air, not landed on heads.
    const turn = (2 * Math.PI * (i + 3)) / this.frames
    const facing = Math.cos(turn)
    const face = facing >= 0 ? 'heads' : 'tails'
    const squash = Math.max(Math.abs(facing), 0.05)
    // The far face sits this far below the near one (above when negative).
    const depth = Math.sin(turn) * COIN_THICK * (facing >= 0 ? 1 : -1)
    const near = 64 - depth / 2
    const far = 64 + depth / 2
    const ry = 61 * squash
    return `
    <defs>${COIN_DEFS}${RIM_DEF}</defs>
    <ellipse cx="64" cy="${far}" rx="61" ry="${ry}" fill="${COIN_EDGE}"/>
    <rect x="3" y="${Math.min(near, far)}" width="122" height="${Math.abs(depth)}" fill="url(#rim)"/>
    <g transform="translate(64 ${near}) scale(1 ${squash}) translate(-64 -64)">
      ${coinFaceBody(face)}
      <circle cx="64" cy="64" r="61" fill="#000" fill-opacity="${(0.32 * (1 - Math.abs(facing))).toFixed(3)}"/>
    </g>`
  },
}

const WHEEL = {
  rim: await color(ROULETTE_CSS, 'roulette-rim'),
  rimEdge: await color(ROULETTE_CSS, 'roulette-rim-edge'),
  track: await color(ROULETTE_CSS, 'roulette-track'),
  fret: await color(ROULETTE_CSS, 'roulette-fret'),
  metal: await color(ROULETTE_CSS, 'roulette-metal'),
  cone: await color(ROULETTE_CSS, 'roulette-cone'),
  ball: await color(ROULETTE_CSS, 'roulette-ball'),
}
const SLOT = 360 / POCKETS

/** A point on the wheel (100 across, as the site's), clockwise from the top. */
function at(r: number, degrees: number) {
  const a = (degrees * Math.PI) / 180
  return { x: 50 + r * Math.sin(a), y: 50 - r * Math.cos(a) }
}

function sector(r0: number, r1: number, from: number, to: number): string {
  const a = at(r1, from)
  const b = at(r1, to)
  const c = at(r0, to)
  const d = at(r0, from)
  return `M${a.x} ${a.y}A${r1} ${r1} 0 0 1 ${b.x} ${b.y}L${c.x} ${c.y}A${r0} ${r0} 0 0 0 ${d.x} ${d.y}Z`
}

/** The ball's path round the track, and how far back its blur trails. */
const BALL_TRACK = 41.6
const BALL_R = 4.4
const TRAIL = [
  { back: 13, opacity: 0.38, r: 3.9 },
  { back: 26, opacity: 0.16, r: 3.3 },
]

/**
 * The ball running round the wheel, as on the site's small wheel
 * (src/games/roulette/CardArt.tsx) but drawn for 30 pixels: a wider track, a
 * bigger ball with a blur behind it, and the turret turning the other way.
 * The ball goes round twice a loop; the turret looks the same every quarter
 * turn, so a quarter turn a loop joins up.
 */
const ROLL: Loop = {
  frames: 24,
  delay: 5,
  frame(i) {
    const t = i / this.frames
    return wheelSvg({ turret: 90 * t, ball: { r: BALL_TRACK, at: -720 * t }, trail: true })
  },
}

/** Where the ball rests in the still wheel: in a pocket, as on the site's. */
const BALL_REST = 30.5

/** The wheel at rest, the mark in roulette's heading: the ball in a pocket, as on the site. */
function restingWheel(): string {
  return wheelSvg({ turret: 0, ball: { r: BALL_REST, at: 6 * SLOT }, trail: false })
}

function wheelSvg(o: { turret: number; ball: { r: number; at: number }; trail: boolean }): string {
  const pockets = WHEEL_ORDER.map((n, k) => {
    const d = sector(23, 38, k * SLOT - SLOT / 2, k * SLOT + SLOT / 2)
    return `<path d="${d}" fill="${POCKET[pocketColor(n)]}" stroke="${WHEEL.fret}" stroke-width="0.4"/>`
  }).join('')
  const spokes = [0, 90, 180, 270]
    .map((deg) => {
      const tip = at(14, deg + o.turret)
      return `<line x1="50" y1="50" x2="${tip.x}" y2="${tip.y}" stroke="${WHEEL.metal}" stroke-width="3.2" stroke-linecap="round"/>`
    })
    .join('')
  const trail = o.trail
    ? TRAIL.map(({ back, opacity, r }) => {
        const p = at(o.ball.r, o.ball.at + back)
        return `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${WHEEL.ball}" fill-opacity="${opacity}"/>`
      }).join('')
    : ''
  const now = at(o.ball.r, o.ball.at)
  return `
    <g transform="scale(${SIZE / 100})">
      <circle cx="50" cy="50" r="49.6" fill="${LINE}"/>
      <circle cx="50" cy="50" r="48.4" fill="${WHEEL.rim}" stroke="${WHEEL.rimEdge}" stroke-width="1.6"/>
      <circle cx="50" cy="50" r="46" fill="${WHEEL.track}"/>
      ${pockets}
      <circle cx="50" cy="50" r="23" fill="${WHEEL.cone}"/>
      ${spokes}
      <circle cx="50" cy="50" r="5" fill="${WHEEL.metal}"/>
      ${trail}
      <circle cx="${now.x}" cy="${now.y}" r="${BALL_R}" fill="${WHEEL.ball}"/>
    </g>`
}

const LOOPS: Record<Motion, Loop> = { flip: FLIP, roll: ROLL }

/** Discord refuses an emoji over 256 KiB. */
const EMOJI_MOST_BYTES = 256 * 1024

const run = promisify(execFile)

// ---------------------------------------------------------------- drawing

function svg(body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${body}</svg>`
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: SIZE, height: SIZE },
    deviceScaleFactor: 1,
  })
  async function draw(body: string, file: string) {
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${svg(body)}</body></html>`,
    )
    await page.evaluate('document.fonts.ready')
    await writeFile(file, await page.locator('svg').screenshot({ omitBackground: true }))
  }
  const named = process.argv.slice(2)
  const wanted = (set: 'coins' | 'pockets' | 'marks' | 'motion') =>
    named.length === 0 || named.includes(set)
  if (wanted('coins')) {
    await mkdir(ART.coins.dir, { recursive: true })
    for (const face of COIN_FACES) await draw(coinSvg(face), join(ART.coins.dir, `${face}.png`))
    console.log(`Drew ${COIN_FACES.length} coins into ${ART.coins.dir}`)
  }
  if (wanted('pockets')) {
    await mkdir(ART.pockets.dir, { recursive: true })
    for (const key of ALL_POCKETS) await draw(ballSvg(key), join(ART.pockets.dir, `${key}.png`))
    console.log(`Drew ${ALL_POCKETS.length} balls into ${ART.pockets.dir}`)
  }
  if (wanted('marks')) {
    await mkdir(ART.marks.dir, { recursive: true })
    await draw(restingWheel(), join(ART.marks.dir, 'wheel.png'))
    console.log(`Drew the wheel into ${ART.marks.dir}`)
  }
  if (wanted('motion')) {
    await mkdir(ART.motion.dir, { recursive: true })
    for (const key of MOTIONS) {
      const loop = LOOPS[key]
      const frames = await mkdtemp(join(tmpdir(), `emoji-${key}-`))
      try {
        for (let i = 0; i < loop.frames; i++) {
          await draw(loop.frame(i), join(frames, `${String(i).padStart(3, '0')}.png`))
        }
        const gif = join(ART.motion.dir, `${key}.gif`)
        // One palette for the whole loop; a GIF pixel is clear or not, so the edge is cut at half.
        await run('ffmpeg', [
          ...['-v', 'error', '-y', '-framerate', `100/${loop.delay}`],
          ...['-i', join(frames, '%03d.png')],
          '-filter_complex',
          '[0:v]split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=full[p];' +
            '[b][p]paletteuse=dither=none:alpha_threshold=128',
          ...['-loop', '0', gif],
        ])
        const { size } = await stat(gif)
        if (size > EMOJI_MOST_BYTES)
          throw new Error(`${gif} is ${size} bytes, over Discord's limit`)
        console.log(`Drew ${gif}: ${loop.frames} frames, ${Math.round(size / 1024)} KiB`)
      } finally {
        await rm(frames, { recursive: true, force: true })
      }
    }
  }
} finally {
  await browser.close()
}
