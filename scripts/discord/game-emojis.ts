/**
 * Draws the Discord bot's coin and roulette emojis (bot/emojis.ts) into
 * bot/assets/coins/ and bot/assets/pockets/: the coin's two faces and the
 * coin spinning edge on, and a ball for each of roulette's 37 numbers. Each
 * is a 128x128 PNG with a clear background, the size Discord takes for an
 * emoji. Run it again only when the art changes, then raise
 * COIN_ART_VERSION or POCKET_ART_VERSION so the bot swaps its emojis.
 *
 *   node scripts/discord/game-emojis.ts
 *
 * The art follows the site's (src/games/coinflip/Coin.tsx and
 * src/games/roulette/NumberChip.tsx): a silver coin with the crown for heads
 * and the star for tails, and the number on a ball of its pocket's color
 * with a darker rim. The colors and shapes are read from the site's own
 * files, so the two cannot drift apart. Numbers are set in Inter Black, as
 * installed where this was run.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { chromium } from '@playwright/test'

import { ALL_POCKETS, ART, COIN_FACES, type CoinFace } from '../../bot/emojis.ts'
import { pocketColor } from '../../shared/games/roulette.ts'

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
  const r = 61
  // The face's mark as large as the rim allows: an emoji shows at about 22 pixels.
  const icon = 70
  return `
    <defs>${COIN_DEFS}</defs>
    <circle cx="64" cy="64" r="${r}" fill="url(#metal)"/>
    <circle cx="64" cy="64" r="${r - 3.5}" fill="none" stroke="${COIN_EDGE}" stroke-width="7"/>
    <circle cx="64" cy="64" r="${r - 8.5}" fill="none" stroke="${COIN_SHINE}" stroke-opacity="0.7" stroke-width="3"/>
    <path d="${FACE_ICON[face]}" fill="${COIN_INK}"
      transform="translate(${64 - icon / 2} ${64 - icon / 2}) scale(${icon / 24})"/>`
}

/** The coin in the air: edge on, its rim catching the light, with the swish of its turn. */
function coinEdge(): string {
  return `
    <defs>
      ${COIN_DEFS}
      <linearGradient id="rim" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${COIN_EDGE}"/>
        <stop offset="0.45" stop-color="${COIN_SHINE}"/>
        <stop offset="1" stop-color="${COIN_EDGE}"/>
      </linearGradient>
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
  await mkdir(ART.coins.dir, { recursive: true })
  for (const face of COIN_FACES) await draw(coinSvg(face), join(ART.coins.dir, `${face}.png`))
  await mkdir(ART.pockets.dir, { recursive: true })
  for (const key of ALL_POCKETS) await draw(ballSvg(key), join(ART.pockets.dir, `${key}.png`))
  console.log(
    `Drew ${COIN_FACES.length} coins into ${ART.coins.dir} and ${ALL_POCKETS.length} balls into ${ART.pockets.dir}`,
  )
} finally {
  await browser.close()
}
