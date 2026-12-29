#!/usr/bin/env bun
/**
 * Rooftop Icons ("Rooftop Blade") — Single source of truth for all Rooftop UI icons.
 *
 * Distinct from generic Lucide wireframes and sharp geometric stencils:
 *   1. Solid sculpted silhouettes (`fill="currentColor"`, `fill-rule="evenodd"`, zero thin strokes)
 *      on a strict 24x24 optical grid (2u margin, live zone 2..22).
 *   2. Warm squircle curves & plush rounded capsules echoing Rooftop's Plus Jakarta Sans + night
 *      rooftop warmth — paired with crisp Rooftop Blade angled accents inspired by `#39 R-Blade`.
 *   3. Negative-space cutouts punched directly into solid forms so small 14-16px dock/sidebar icons
 *      stay unmistakable and razor-sharp.
 *   4. Every "-off" state is mathematically sliced from its exact "on" twin via a clean parallel
 *      knockout channel + angled Rooftop blade slash (pure <path>, zero <mask>).
 *
 * Usage:
 *   bun tools/rooftop-icons.ts                     Write clients/web/icons.ts, clients/desktop/assets/icons/*.svg,
 *                                                  and rooftop.gg icon library data/SVGs.
 *   bun tools/rooftop-icons.ts --sheet out.html    Render a before/after visual review sheet.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IconMeta } from './rooftop-icons/types'
import { VOICE_ICONS } from './rooftop-icons/voice'
import { VIDEO_ICONS } from './rooftop-icons/video'
import { CHAT_ICONS } from './rooftop-icons/chat'
import { PEOPLE_ICONS } from './rooftop-icons/people'
import { NAV_ICONS } from './rooftop-icons/nav'
import { SETTINGS_ICONS } from './rooftop-icons/settings'
import { ACTIONS_ICONS } from './rooftop-icons/actions'

// The drawing helpers and each section of icons are in files of their own (`rooftop-icons/`).
export {
  type CategoryId, type IconMeta,
} from './rooftop-icons/types'

// ---- Complete Rooftop Blade Library ----
export const ROOFTOP_ICONS: IconMeta[] = [
  ...VOICE_ICONS, ...VIDEO_ICONS, ...CHAT_ICONS, ...PEOPLE_ICONS, ...NAV_ICONS, ...SETTINGS_ICONS, ...ACTIONS_ICONS,
]

export function renderSvgInner(ico: IconMeta): string {
  const rule = ico.evenOdd ? ' fill-rule="evenodd" clip-rule="evenodd"' : ''
  return `<path fill="currentColor" stroke="none"${rule} d="${ico.d}"/>`
}

export function renderStandaloneSvg(ico: IconMeta): string {
  const rule = ico.evenOdd ? ' fill-rule="evenodd" clip-rule="evenodd"' : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path${rule} d="${ico.d}"/></svg>\n`
}

function writeBeforeAfterSheet(outPath: string, root: string): void {
  // Read current Lucide icons from clients/desktop/assets/icons or clients/web/icons.ts as "before"
  const srcIconsText = readFileSync(join(root, 'clients/web', 'icons.ts'), 'utf8')
  const beforeMap = new Map<string, string>()
  const re = /^\s*"([^"]+)":\s*"((?:\\.|[^"\\])*)"/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(srcIconsText)) !== null) {
    beforeMap.set(m[1]!, JSON.parse(`"${m[2]!}"`))
  }

  const renderCard = (ico: IconMeta, theme: 'dark' | 'light') => {
    const oldInner = beforeMap.get(ico.name) ?? ''
    const isOldFilled = oldInner.includes('fill="currentColor"')
    const beforeSvg = `<svg viewBox="0 0 24 24" width="32" height="32" fill="${isOldFilled ? 'currentColor' : 'none'}" stroke="${isOldFilled ? 'none' : 'currentColor'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${oldInner}</svg>`
    const afterBig = `<svg viewBox="0 0 24 24" width="36" height="36">${renderSvgInner(ico)}</svg>`
    const afterSm = `<svg viewBox="0 0 24 24" width="16" height="16">${renderSvgInner(ico)}</svg>`
    return `<div class="card ${theme}">
      <div class="pair">
        <span class="old">${beforeSvg}</span>
        <span class="new">${afterBig}</span>
        <span class="sm">${afterSm}</span>
      </div>
      <div class="meta"><b>${ico.name}</b><span>${ico.fr}</span></div>
    </div>`
  }

  const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Rooftop Blade Icons — Visual Review (${ROOFTOP_ICONS.length})</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Inter, system-ui, sans-serif; background: #0A0A0C; color: #F7F7FA; padding: 24px; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  p { margin: 0 0 18px; color: #9E92FF; font-size: 13px; }
  .grid { display: grid; grid-template-columns: repeat(8, 1fr); gap: 8px; }
  .card { border-radius: 10px; padding: 10px 8px 8px; display: flex; flex-direction: column; align-items: center; gap: 6px; }
  .card.dark { background: #131317; border: 1px solid rgba(255,255,255,0.08); color: #F7F7FA; }
  .card.light { background: #FFFFFF; border: 1px solid rgba(20,16,32,0.12); color: #16151D; }
  .pair { display: flex; align-items: center; gap: 10px; }
  .old { opacity: 0.42; display: flex; }
  .new { color: currentColor; display: flex; }
  .sm { color: #9E92FF; display: flex; }
  .card.light .sm { color: #6554FA; }
  .meta { text-align: center; line-height: 1.25; }
  .meta b { display: block; font-size: 10px; font-family: ui-monospace, monospace; }
  .meta span { display: block; font-size: 9px; opacity: 0.58; }
  .light-sec { margin-top: 24px; background: #F3EFE8; color: #16151D; padding: 18px; border-radius: 14px; }
  .light-sec h2 { margin: 0 0 12px; font-size: 15px; }
</style></head><body>
  <h1>Rooftop Blade Icons — ${ROOFTOP_ICONS.length} icônes (Avant Lucide · Après 36px · Réel 16px)</h1>
  <p>Obsidian #0A0A0C + Electric Violet #6554FA · Solid sculpted + Rooftop Blade slash</p>
  <div class="grid">${ROOFTOP_ICONS.map((i) => renderCard(i, 'dark')).join('')}</div>
  <div class="light-sec">
    <h2>Aperçu thème Papier (#F3EFE8) — Top 24 icônes clés</h2>
    <div class="grid">${ROOFTOP_ICONS.slice(0, 24).map((i) => renderCard(i, 'light')).join('')}</div>
  </div>
</body></html>`
  writeFileSync(outPath, html)
  console.log(`Wrote visual review sheet (${ROOFTOP_ICONS.length} icons) -> ${outPath}`)
}

function syncAllTargets(root: string): void {
  // Verify unique icon names in ROOFTOP_ICONS
  const srcIconsPath = join(root, 'clients/web', 'icons.ts')
  const drawnKeys = new Set<string>()
  for (const ico of ROOFTOP_ICONS) {
    if (drawnKeys.has(ico.name)) throw new Error(`Duplicate icon in ROOFTOP_ICONS: ${ico.name}`)
    drawnKeys.add(ico.name)
  }

  // 1. Write rooftop/src/icons.ts
  const tsLines = [
    '// Rooftop Blade Icons — bespoke filled vector icon set generated by tools/rooftop-icons.ts.',
    '// Single source of truth across Desktop (Rust GPUI), Web, Mobile, and rooftop.gg/icons.',
    'export const ICONS: Record<string, string> = {',
    ...ROOFTOP_ICONS.map((ico) => `  ${JSON.stringify(ico.name)}: ${JSON.stringify(renderSvgInner(ico))},`),
    '}',
    '',
    'export const icon = (name: string): string => `<svg class="ico" viewBox="0 0 24 24" fill="currentColor" stroke="none">${ICONS[name] ?? \'\'}</svg>`',
    '',
  ]
  writeFileSync(srcIconsPath, tsLines.join('\n'))
  console.log(`Wrote ${ROOFTOP_ICONS.length} icons -> ${srcIconsPath}`)

  // 2. Write rooftop/native/assets/icons/*.svg and prune removed SVGs
  const nativeIconsDir = join(root, 'clients/desktop', 'assets', 'icons')
  mkdirSync(nativeIconsDir, { recursive: true })
  for (const ico of ROOFTOP_ICONS) {
    writeFileSync(join(nativeIconsDir, `${ico.name}.svg`), renderStandaloneSvg(ico))
  }
  let pruned = 0
  for (const file of readdirSync(nativeIconsDir)) {
    if (!file.endsWith('.svg')) continue
    const name = file.slice(0, -4)
    if (!drawnKeys.has(name)) {
      unlinkSync(join(nativeIconsDir, file))
      pruned++
    }
  }
  console.log(`Wrote ${ROOFTOP_ICONS.length} SVGs -> ${nativeIconsDir}${pruned ? ` (pruned ${pruned})` : ''}`)

  // 2b. Sync icon entries in rooftop/native/crates/rooftop-core/src/assets_gen.rs
  const assetsGenPath = join(root, 'clients/desktop', 'crates', 'rooftop-core', 'src', 'assets_gen.rs')
  if (existsSync(assetsGenPath)) {
    const existingGen = readFileSync(assetsGenPath, 'utf8')
    const iconAssetLines = ROOFTOP_ICONS.map(
      (ico) => `    ("icons/${ico.name}.svg", include_bytes!("../../../assets/icons/${ico.name}.svg")),`,
    ).join('\n')
    const updatedGen = existingGen.replace(
      /(pub const SVG_ASSETS: &\[\(&str, &\[u8\]\)\] = &\[\n)(?:\s+\("icons\/[^"]+", include_bytes!\("\.\.\/\.\.\/\.\.\/assets\/icons\/[^"]+"\)\),\n)+/,
      `$1${iconAssetLines}\n`,
    )
    if (updatedGen !== existingGen) {
      writeFileSync(assetsGenPath, updatedGen)
      console.log(`Synced ${ROOFTOP_ICONS.length} icons -> ${assetsGenPath}`)
    }
  }

  // 3. Export to companion website repo (../rooftop.gg) if present
  const siteRoot = join(root, '..', 'rooftop.gg')
  if (existsSync(siteRoot)) {
    // Store downloadable SVGs/JSON/ZIP under /icon-pack so they never collide with the /icons page route.
    const pubIconsDir = join(siteRoot, 'public', 'icon-pack')
    mkdirSync(pubIconsDir, { recursive: true })
    for (const ico of ROOFTOP_ICONS) {
      writeFileSync(join(pubIconsDir, `${ico.name}.svg`), renderStandaloneSvg(ico))
    }
    for (const file of readdirSync(pubIconsDir)) {
      if (!file.endsWith('.svg')) continue
      if (!drawnKeys.has(file.slice(0, -4))) unlinkSync(join(pubIconsDir, file))
    }
    const licenseText = [
      'Rooftop Icons - Creative Commons Attribution 4.0 International (CC BY 4.0)',
      'Copyright (c) 2026 Solar Beam SAS (https://rooftop.gg/icons)',
      '',
      'This icon set is licensed under Creative Commons Attribution 4.0 International (CC BY 4.0).',
      'Full legal code: https://creativecommons.org/licenses/by/4.0/legalcode',
      '',
      'You are free to:',
      '- Share: copy and redistribute the icons in any medium or format.',
      '- Adapt: remix, transform, and build upon the icons for any purpose, including commercial projects.',
      '',
      'Under the following term:',
      '- Attribution: give appropriate credit with a link back to https://rooftop.gg/icons',
      '  Example: "Icons by Rooftop (https://rooftop.gg/icons)"',
      '',
      'Note: The Rooftop wordmark and R-Blade brand logo are not covered by this icon license.',
      '',
    ].join('\n')
    const jsonPack = {
      name: 'Rooftop Icons',
      version: '1.0.0',
      grid: 24,
      count: ROOFTOP_ICONS.length,
      owner: 'Solar Beam SAS (rooftop.gg)',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://rooftop.gg/icons/LICENSE',
      attribution: 'Icons by Rooftop (https://rooftop.gg/icons)',
      icons: ROOFTOP_ICONS.map(({ name, category, fr, en, tags, d, evenOdd }) => ({
        name,
        category,
        fr,
        en,
        tags,
        d,
        ...(evenOdd ? { evenOdd: true } : {}),
      })),
    }
    writeFileSync(join(pubIconsDir, 'rooftop-icons.json'), JSON.stringify(jsonPack, null, 2) + '\n')
    writeFileSync(join(pubIconsDir, 'LICENSE.txt'), licenseText)

    const siteDataPath = join(siteRoot, 'src', 'icons-data.ts')
    const siteTs = [
      '// Auto-generated from rooftop/tools/rooftop-icons.ts — do not hand-edit.',
      "export type IconCategory = 'voice' | 'video' | 'chat' | 'people' | 'nav' | 'settings' | 'actions'",
      '',
      'export interface RooftopIcon {',
      '  name: string',
      '  category: IconCategory',
      '  fr: string',
      '  en: string',
      '  tags: string[]',
      '  d: string',
      '  evenOdd?: boolean',
      '}',
      '',
      `export const ROOFTOP_ICONS: readonly RooftopIcon[] = ${JSON.stringify(
        ROOFTOP_ICONS.map(({ name, category, fr, en, tags, d, evenOdd }) => ({
          name,
          category,
          fr,
          en,
          tags,
          d,
          ...(evenOdd ? { evenOdd: true } : {}),
        })),
        null,
        2,
      )}`,
      '',
    ]
    writeFileSync(siteDataPath, siteTs.join('\n'))
    console.log(`Exported ${ROOFTOP_ICONS.length} icons + JSON pack -> ${siteRoot}`)
  }
}

if (import.meta.main) {
  const root = join(import.meta.dir, '..')
  const sheetIdx = process.argv.indexOf('--sheet')
  const sheetPath = sheetIdx > 0 ? process.argv[sheetIdx + 1] : undefined
  if (sheetPath) {
    writeBeforeAfterSheet(sheetPath, root)
  } else {
    syncAllTargets(root)
  }
}
