import { Resvg, initWasm } from '@resvg/resvg-wasm'
import engine from '@resvg/resvg-wasm/index_bg.wasm' with { type: 'file' }
// Barlow 500 in one file: @fontsource/barlow 5.3.0's latin, latin-ext and vietnamese files merged with fontTools
// (the engine, given three files of one family, picks among them at random and drops letters).
import body from './fonts/barlow-500.woff2' with { type: 'file' }
import { BARLOW } from './fonts/barlow-500'
import mark from '../../clients/web/public/assets/rooftop-mark.svg' with { type: 'file' }

/**
 * An invitation, as a messaging app shows it. Someone pastes the place's link to a friend: the
 * app that carries the message reads the page's head and shows a picture, a title and a line.
 * Without them the link is a bare address, and nobody knows what is behind it.
 *
 * The picture is the place's own door: its face, its name, how many people are in. It is drawn
 * here, by the server, so a place that nobody else knows about still has one.
 */
export interface Shown {
  name: string
  /** People who are in (not the banned). */
  members: number
  /** The place asks for a password at the door. */
  password: boolean
  /** The place's picture, as it was posted. */
  icon?: Uint8Array | null
}

/** look: the picture's design. A new one changes every picture's address, so no app keeps showing the old one. */
export const CARD = { width: 1200, height: 630, type: 'image/jpeg', look: 2 } as const

export type Lang = 'fr' | 'en'

const count = (members: number, lang: Lang): string => (members > 1 ? `${members} ${lang === 'fr' ? 'membres' : 'members'}` : '')

/** What a messaging app writes beside the picture. What comes first is what survives being cut. */
export function words(place: Shown, lang: Lang = 'en'): { title: string; description: string; picture: string } {
  const many = count(place.members, lang)
  if (lang === 'fr') return {
    title: `Rejoins ${place.name}`,
    description: `${many ? `${many}. ` : ''}Parle, appelle et partage ton écran. Ouvre le lien, tape un prénom${place.password ? ' et le mot de passe' : ''}, tu es dedans : rien à installer, aucune pièce d'identité, aucune pub.`,
    picture: `Une invitation à ${place.name}${many ? `, ${many}` : ''}.`,
  }
  return {
    title: `Join ${place.name}`,
    description: `${many ? `${many}. ` : ''}Talk, call and share your screen. Open the link, type a first name${place.password ? ' and the password' : ''}, you are in: nothing to install, no ID, no ads.`,
    picture: `An invitation to ${place.name}${many ? `, ${many}` : ''}.`,
  }
}

const escape = (text: string): string => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`)

/** The plate's letter: the name's first letter or digit, as a capital only if the font draws that one capital (ĳ → Ĳ, µ → Μ, ß → SS are not). */
export function initialOf(name: string): string {
  const first = [...name].find((one) => /[\p{L}\p{N}]/u.test(one)) ?? ''
  const up = first.toUpperCase()
  return [...up].length === 1 && BARLOW.test(up) ? up : first
}

/** The name as the app's letters can draw it, as the font file itself says. An emoji is left out; a letter it does not have leaves the name out. */
export function drawable(name: string): string {
  let out = ''
  for (const one of name.normalize('NFC')) {
    if (BARLOW.test(one)) out += one
    else if (/\p{L}/u.test(one)) return ''
  }
  return out.replace(/\s+/g, ' ').trim()
}

interface Kit { fonts: Uint8Array[]; mark: string }
let kit: Promise<Kit> | null = null
const bytes = async (path: string): Promise<Uint8Array> => new Uint8Array(await Bun.file(path).arrayBuffer())
const jpeg = async (from: Uint8Array, width: number, height: number, quality = 84): Promise<Uint8Array> => new Bun.Image(from).resize(width, height).jpeg({ quality }).bytes()
/** The engine, the app's letters and its mark: read once, when the first invitation is asked for. */
const prepare = (): Promise<Kit> => (kit ??= (async () => {
  await initWasm(await bytes(engine))
  const fonts = [await bytes(body)]
  return { fonts, mark: Buffer.from(await bytes(mark)).toString('base64') }
})())

const BODY = 'Barlow'
const render = (svg: string, fonts: Uint8Array[]): InstanceType<typeof Resvg> => new Resvg(svg, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: BODY }, textRendering: 2, shapeRendering: 2 })
const text = (at: { x: number; y: number; size: number; fill: string; weight?: number; spacing?: number; anchor?: 'start' | 'middle' | 'end' }, words: string): string =>
  `<text x="${at.x}" y="${at.y}" font-family="${BODY}" font-weight="${at.weight ?? 500}" font-size="${at.size}" letter-spacing="${at.spacing ?? 0}" text-anchor="${at.anchor ?? 'start'}" fill="${at.fill}">${escape(words)}</text>`
const frame = (inner: string): string => `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.width}" height="${CARD.height}" viewBox="0 0 ${CARD.width} ${CARD.height}">${inner}</svg>`
/** How some words come out: how wide, and how high their ink rises above the line they sit on. */
const inkOf = (words: string, size: number, fonts: Uint8Array[]): { width: number; rise: number } => {
  const made = render(frame(text({ x: 0, y: size * 2, size, fill: '#000' }, words)), fonts)
  const box = made.getBBox()
  made.free()
  return box ? { width: box.x + box.width, rise: size * 2 - box.y } : { width: 0, rise: 0 }
}

/** The app's colours (clients/web/app/shell/palettes.css, dark): the ground, the ink, the violet of what is yours, the green of who is there. */
const INK = { ground: '#0A0A0C', plate: '#131317', line: '#2C2C36', text: '#F7F7FA', soft: '#A6A6B6', violet: '#6554FA', light: '#9E92FF', here: '#34E58C' } as const
const FACE = { x: 96, y: 150, size: 232, round: 52 }
const NAME = { most: 124, least: 64, room: 1200 - 384 - 96, x: 384 }

const LABEL = { size: 30, gap: 18 }

/**
 * Where the words go: the name as large as it fits, cut short when it would be too small to read in a chat, and the
 * line « Tu es invité sur » above it, lifted when the name's accents (« Équipe », « Ấn Độ ») would reach it.
 */
export async function layout(place: Pick<Shown, 'name'>, lang: Lang = 'en'): Promise<{ name: string; said: string; size: number; label: number; line: number; top: number }> {
  const { fonts } = await prepare()
  let name = drawable(place.name)
  let size = NAME.most
  if (name) {
    const wide = (words: string): number => inkOf(words, 100, fonts).width / 100
    let em = wide(name)
    if (em * NAME.least > NAME.room) {
      // About what fits first, then letter by letter.
      name = `${name.slice(0, Math.max(4, Math.floor(name.length * NAME.room / (em * NAME.least)))).trimEnd()}…`
      em = wide(name)
      for (let tries = 0; em * NAME.least > NAME.room && name.length > 4 && tries < 12; tries += 1) {
        name = `${name.slice(0, -2).trimEnd()}…`
        em = wide(name)
      }
    }
    size = Math.max(NAME.least, Math.min(NAME.most, Math.floor(NAME.room / em)))
  }
  // A name the letters cannot write is left to the title beside the picture: the invitation alone here.
  const said = name || (lang === 'fr' ? 'Tu es invité' : 'You are invited')
  if (!name) size = 96
  const middle = FACE.y + FACE.size / 2
  const line = Math.round(middle + size * 0.34 + (name ? 4 : -10))
  const top = line - inkOf(said, size, fonts).rise
  // The line's own letters go a fifth of their size below it; a gap, then the name's highest ink.
  const label = Math.round(Math.min(middle - 62, top - LABEL.size * 0.2 - LABEL.gap))
  return { name, said, size, label, line, top }
}

/** The invitation's picture: 1200 x 630, a JPEG light enough for every messaging app. */
export async function card(place: Shown, lang: Lang = 'en'): Promise<Uint8Array> {
  const { fonts, mark } = await prepare()
  let face = ''
  if (place.icon) {
    try { face = Buffer.from(await jpeg(place.icon, FACE.size * 2, FACE.size * 2, 90)).toString('base64') } catch { /* not a picture we can read: its letter instead */ }
  }
  const { name, said, size, label, line } = await layout(place, lang)
  const many = count(place.members, lang)
  const letter = initialOf(name)
  const middle = FACE.y + FACE.size / 2
  const { x, y, size: side, round } = FACE

  const svg = frame(`
    <defs>
      <radialGradient id="glow" cx="0.22" cy="0.42" r="0.62"><stop offset="0" stop-color="${INK.violet}" stop-opacity="0.26"/><stop offset="1" stop-color="${INK.violet}" stop-opacity="0"/></radialGradient>
      <linearGradient id="plate" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7665FF"/><stop offset="0.52" stop-color="#6C5BFF"/><stop offset="1" stop-color="#4435CC"/></linearGradient>
      <clipPath id="face"><rect x="${x}" y="${y}" width="${side}" height="${side}" rx="${round}"/></clipPath>
    </defs>
    <rect width="1200" height="630" fill="${INK.ground}"/>
    <rect width="1200" height="630" fill="url(#glow)"/>
    ${face
      ? `<image href="data:image/jpeg;base64,${face}" x="${x}" y="${y}" width="${side}" height="${side}" clip-path="url(#face)" preserveAspectRatio="xMidYMid slice"/>`
      : `<rect x="${x}" y="${y}" width="${side}" height="${side}" rx="${round}" fill="url(#plate)"/>${letter ? text({ x: x + side / 2, y: y + side / 2 + 40, size: 112, fill: INK.text, anchor: 'middle' }, letter) : `<image href="data:image/svg+xml;base64,${mark}" x="${x}" y="${y}" width="${side}" height="${side}"/>`}`}
    <rect x="${x + 0.5}" y="${y + 0.5}" width="${side - 1}" height="${side - 1}" rx="${round}" fill="none" stroke="#FFFFFF" stroke-opacity="0.08"/>
    ${name ? text({ x: NAME.x, y: label, size: LABEL.size, fill: INK.soft }, lang === 'fr' ? 'Tu es invité sur' : 'You are invited to') : ''}
    ${text({ x: NAME.x, y: line, size, fill: INK.text }, said)}
    ${many ? `<circle cx="${NAME.x + 9}" cy="${middle + 85}" r="9" fill="${INK.here}"/>${text({ x: NAME.x + 30, y: middle + 96, size: 30, fill: INK.soft }, many)}` : ''}
    <rect x="96" y="470" width="1008" height="1" fill="${INK.line}"/>
    <image href="data:image/svg+xml;base64,${mark}" x="96" y="510" width="52" height="52"/>
    ${text({ x: 164, y: 548, size: 34, weight: 500, fill: INK.text }, 'Rooftop')}
    ${text({ x: 1104, y: 546, size: 26, fill: INK.soft, anchor: 'end' }, lang === 'fr' ? 'Voix, chat et partage d’écran' : 'Voice, chat and screen share')}
  `)
  const made = render(svg, fonts)
  const drawn = made.render()
  const png = drawn.asPng()
  drawn.free()
  made.free()
  return new Bun.Image(png).jpeg({ quality: 88 }).bytes()
}
