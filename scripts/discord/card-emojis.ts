/**
 * Draws the Discord bot's card emojis (bot/cards.ts) into bot/assets/cards/:
 * the 52 faces and a back, each a 128x128 PNG with a clear background, the
 * size Discord takes for an emoji, and blackjack's mark for its heading
 * into bot/assets/marks/: the king of hearts and the ace of spades, fanned.
 * Run it again only when the art changes, then raise CARD_ART_VERSION (or
 * MARK_ART_VERSION for the mark) so the bot swaps its emojis.
 *
 *   node scripts/discord/card-emojis.ts         the cards and the mark
 *   node scripts/discord/card-emojis.ts mark    only the mark
 *
 * The art follows the site's cards (src/games/blackjack/Card.tsx and
 * src/theme/games/blackjack.css): the same paper, ink, reds, suit shapes and
 * the Anzul mark on the back. An emoji shows at about 22 to 32 pixels, so a
 * card keeps only what reads at that size: a large rank over a large suit.
 * The ranks are set in Inter Black, as installed where this was run.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { chromium } from '@playwright/test'

import { ALL_CARDS, CARDS_DIR } from '../../bot/cards.ts'
import { ART } from '../../bot/emojis.ts'
import { type Card, rankLabel, type Suit, suitOf } from '../../shared/games/blackjack.ts'

// The card colors, as in src/theme/games/blackjack.css.
const PAPER = '#fbf9f4'
const PAPER_SHADE = '#ebe6da'
const PAPER_EDGE = '#d4cdbd'
const INK = '#1c2130'
const INK_RED = '#d4364a'
const BACK = '#5a4be0'
const BACK_DEEP = '#2b2287'

const ROOT = join(import.meta.dirname, '..', '..')

/** A string constant from one of the site's .tsx files, so the art cannot drift from the site's. */
async function fromSite(file: string, pattern: RegExp): Promise<string> {
  const source = await readFile(join(ROOT, file), 'utf8')
  const found = pattern.exec(source)?.[1]
  if (!found) throw new Error(`Could not find ${pattern} in ${file}`)
  return found
}

// The suit shapes on a 24x24 grid, and the Anzul mark on a 64x64 grid.
const CARD_TSX = 'src/games/blackjack/Card.tsx'
const SUIT_PATHS: Record<Suit, string> = {
  s: await fromSite(CARD_TSX, /\bs: '([^']+)'/),
  h: await fromSite(CARD_TSX, /\bh: '([^']+)'/),
  d: await fromSite(CARD_TSX, /\bd: '([^']+)'/),
  c: await fromSite(CARD_TSX, /\bc: '([^']+)'/),
}
const LOGO_MARK = await fromSite('src/shell/Logo.tsx', /const MARK =\s*'([^']+)'/)

const SIZE = 128
// A card's shape inside the square: playing-card proportions, as tall as the emoji.
const CARD = { x: 20, y: 2, width: 88, height: 124, radius: 11 }

function frame(fill: string, stroke: string, strokeWidth: number): string {
  const inset = strokeWidth / 2
  return `<rect x="${CARD.x + inset}" y="${CARD.y + inset}" width="${CARD.width - strokeWidth}" height="${CARD.height - strokeWidth}" rx="${CARD.radius - inset}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
}

function face(card: Card): string {
  const suit = suitOf(card)
  const ink = suit === 'h' || suit === 'd' ? INK_RED : INK
  const rank = rankLabel(card)
  const wide = rank.length > 1
  const suitSize = 46
  const suitScale = suitSize / 24
  const suitX = SIZE / 2 - suitSize / 2
  const suitY = 72
  return `
    <defs>
      <linearGradient id="paper" x1="0" y1="0" x2="0.45" y2="1">
        <stop offset="0.55" stop-color="${PAPER}"/>
        <stop offset="1" stop-color="${PAPER_SHADE}"/>
      </linearGradient>
    </defs>
    ${frame('url(#paper)', PAPER_EDGE, 3)}
    <text x="${SIZE / 2}" y="64" text-anchor="middle" fill="${ink}"
      font-family="Inter" font-weight="900" font-size="${wide ? 50 : 58}"
      letter-spacing="${wide ? -2.5 : -1}">${rank}</text>
    <path d="${SUIT_PATHS[suit]}" fill="${ink}" transform="translate(${suitX} ${suitY}) scale(${suitScale})"/>`
}

function back(): string {
  const mark = 50
  return `
    <defs>
      <radialGradient id="back" cx="0.5" cy="0.4" r="0.75">
        <stop offset="0" stop-color="${BACK}"/>
        <stop offset="1" stop-color="${BACK_DEEP}"/>
      </radialGradient>
      <pattern id="lines" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="1.4" height="9" fill="rgb(255 255 255 / 0.13)"/>
      </pattern>
      <clipPath id="inside">
        <rect x="${CARD.x + 6}" y="${CARD.y + 6}" width="${CARD.width - 12}" height="${CARD.height - 12}" rx="${CARD.radius - 4}"/>
      </clipPath>
    </defs>
    ${frame(PAPER, PAPER_EDGE, 2)}
    <g clip-path="url(#inside)">
      <rect x="0" y="0" width="${SIZE}" height="${SIZE}" fill="url(#back)"/>
      <rect x="0" y="0" width="${SIZE}" height="${SIZE}" fill="url(#lines)"/>
    </g>
    <path d="${LOGO_MARK}" fill="rgb(255 255 255 / 0.78)"
      transform="translate(${SIZE / 2 - mark / 2} ${SIZE / 2 - mark / 2 - 2}) scale(${mark / 64})"/>`
}

/**
 * Blackjack's mark: the king of hearts behind the ace of spades, fanned from
 * their foot, the ace lifted off the king by a soft shadow. At the size of a
 * heading it reads as two cards, one red and one black.
 */
function fan(): string {
  return `
    <defs>
      <filter id="lift" x="-25%" y="-25%" width="150%" height="150%">
        <feDropShadow dx="-3" dy="2" stdDeviation="2.5" flood-color="#000" flood-opacity="0.4"/>
      </filter>
    </defs>
    <g transform="translate(${SIZE / 2} ${SIZE / 2}) scale(0.74) translate(${-SIZE / 2 + 3} ${-SIZE / 2 - 4})">
      <g transform="rotate(-15 ${SIZE / 2} 126) translate(-13 0)">${face('Kh')}</g>
      <g filter="url(#lift)" transform="rotate(11 ${SIZE / 2} 126) translate(13 0)">${face('As')}</g>
    </g>`
}

function svg(body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${body}</svg>`
}

const onlyMark = process.argv.slice(2).includes('mark')

const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: SIZE, height: SIZE },
    deviceScaleFactor: 1,
  })
  const draw = async (body: string, file: string) => {
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${svg(body)}</body></html>`,
    )
    await page.evaluate('document.fonts.ready')
    await writeFile(file, await page.locator('svg').screenshot({ omitBackground: true }))
  }
  if (!onlyMark) {
    await mkdir(CARDS_DIR, { recursive: true })
    for (const card of ALL_CARDS) {
      await draw(card === 'back' ? back() : face(card), join(CARDS_DIR, `${card}.png`))
    }
    console.log(`Drew ${ALL_CARDS.length} cards into ${CARDS_DIR}`)
  }
  await mkdir(ART.marks.dir, { recursive: true })
  await draw(fan(), join(ART.marks.dir, 'cards.png'))
  console.log(`Drew blackjack's mark into ${ART.marks.dir}`)
} finally {
  await browser.close()
}
