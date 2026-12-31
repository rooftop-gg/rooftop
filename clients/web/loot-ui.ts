/**
 * In-client Loot & Inventory tab (`#lootpanel`) for Rooftop Web (desktop & mobile).
 * Lets members crack open earned Rooftop Collector Lootboxes, track live voice progress
 * toward limited drops, and manage / equip their collectible badges.
 */
import {
  BADGE_CATALOG, EARLY_26_BADGE, EARLY_26_CUTOFF_MS, EARLY_26_VOICE_MS, O4B_BADGE, WEREWOLF_BADGE,
  findBadgeDef, type InventorySnapshot, type LootCrate,
} from '../../shared/badges'
import { el } from './element'
import { icon } from './icons'
import { iconTextButton, textButton } from './buttons'

export interface LootUiDeps {
  lang: () => 'fr' | 'en'
  tr: (fr: string, en: string) => string
  inventory: () => InventorySnapshot
  soundsMuted?: () => boolean
  onToast?: (msg: string) => void
  onRefresh: () => void
  onOpenCrate: (crateId: string) => boolean
  onToggleBadge: (badgeId: string, equipped: boolean) => boolean
  onJoinHub: () => void
  onChange: () => void
}

export interface LootPanel {
  open(): void
  close(): void
  /** Unconditionally clears all reveal state and timers (safe to call on logout even when closed). */
  reset(): void
  isOpen(): boolean
  /** Called when the server confirms a crate was opened. */
  handleOpened(crate: LootCrate): void
  paint(): void
}

const ASSET_CLOSED = 'assets/loot/lootbox-closed.webp'
const ASSET_CRACKED = 'assets/loot/lootbox-cracked.webp'
const ASSET_OPEN = 'assets/loot/lootbox-open.webp'
const ASSET_OPEN_EMPTY = 'assets/loot/lootbox-open-empty.webp'
const ASSET_OPEN_WEBM = 'assets/loot/lootbox-open-alpha.webm'
const ASSET_OPEN_EMPTY_WEBM = 'assets/loot/lootbox-open-empty-alpha.webm'
const BADGE_FRONT = 'assets/badges/early26-front-r-32px.png'
const BADGE_SPIN = 'assets/badges/early26-spin-64px.webp'
const O4B_FRONT = 'assets/badges/o4b-front-32px.png'
const O4B_SPIN = 'assets/badges/o4b-spin-64px.webp'
const WOLF_FRONT = 'assets/badges/werewolf-front-32px.png'
const WOLF_SPIN = 'assets/badges/werewolf-spin-64px.webp'

function badgeAssetFor(rewardId: string, animated: boolean): string {
  if (rewardId === O4B_BADGE) return animated ? O4B_SPIN : O4B_FRONT
  if (rewardId === WEREWOLF_BADGE) return animated ? WOLF_SPIN : WOLF_FRONT
  return animated ? BADGE_SPIN : BADGE_FRONT
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Subtle celebratory warm chord via Web Audio API when cracking a lootbox open. */
function playUnlockChime(muted: boolean): void {
  if (muted || typeof window === 'undefined') return
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return
  try {
    const ctx = new Ctx()
    const now = ctx.currentTime
    // Soft anticipation shimmer + warm major-9th arpeggio (D5 -> F#5 -> A5 -> E6)
    const notes: [number, number, number, number][] = [
      [293.66, 0.02, 0.25, 0.045],
      [587.33, 0.48, 0.42, 0.07],
      [739.99, 0.62, 0.46, 0.075],
      [880.00, 0.76, 0.52, 0.08],
      [1318.51, 0.92, 0.75, 0.07],
    ]
    for (const [freq, delay, dur, gainPeak] of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, now + delay)
      gain.gain.setValueAtTime(0.0001, now + delay)
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + delay + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + delay)
      osc.stop(now + delay + dur + 0.04)
    }
    window.setTimeout(() => { void ctx.close().catch(() => {}) }, 2200)
  } catch { /* ignore audio policy errors */ }
}

function fmtDate(ms: number, lang: 'fr' | 'en'): string {
  try {
    return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date(ms))
  } catch {
    return ''
  }
}

function fmtMinutes(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60_000)
  const secs = Math.floor((Math.max(0, ms) % 60_000) / 1000)
  if (mins >= 10) return '10:00'
  return `${mins}:${String(secs).padStart(2, '0')}`
}

type UnboxPhase = 'idle' | 'opening' | 'revealed'

export function createLootPanel(host: HTMLElement, deps: LootUiDeps): LootPanel {
  let opened = false
  let renderedSig = ''
  let phase: UnboxPhase = 'idle'
  let openingCrateId: string | null = null
  let revealedCrate: LootCrate | null = null
  let confirmedCrate: LootCrate | null = null
  let animDone = false
  let openingMountedSig = ''
  let phaseTimer: ReturnType<typeof setTimeout> | undefined
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined

  const { tr } = deps

  const clearTimers = (): void => {
    clearTimeout(phaseTimer)
    clearTimeout(fallbackTimer)
    clearTimeout(timeoutTimer)
    phaseTimer = undefined
    fallbackTimer = undefined
    timeoutTimer = undefined
  }

  const finishOpeningIfReady = (): void => {
    if (phase !== 'opening' || !animDone || !confirmedCrate) return
    clearTimers()
    revealedCrate = confirmedCrate
    confirmedCrate = null
    openingCrateId = null
    openingMountedSig = ''
    phase = 'revealed'
    renderedSig = ''
    paint()
  }

  const abortOpening = (message: string): void => {
    clearTimers()
    phase = 'idle'
    openingCrateId = null
    revealedCrate = null
    confirmedCrate = null
    animDone = false
    openingMountedSig = ''
    renderedSig = ''
    deps.onToast?.(message)
    paint()
  }

  const startOpening = (crate: LootCrate): void => {
    if (phase === 'opening') return
    clearTimers()
    const ok = deps.onOpenCrate(crate.id)
    if (!ok) {
      deps.onToast?.(tr('Hors ligne · reconnecte-toi pour ouvrir ton coffre.', 'Offline · reconnect to open your lootbox.'))
      return
    }
    openingCrateId = crate.id
    revealedCrate = crate
    confirmedCrate = null
    animDone = prefersReducedMotion()
    openingMountedSig = ''
    phase = 'opening'
    playUnlockChime(deps.soundsMuted?.() ?? false)
    renderedSig = ''
    paint()
    // Safety fallback if the video doesn't fire `ended` or isn't supported
    if (!animDone) {
      fallbackTimer = setTimeout(() => {
        if (phase === 'opening') {
          animDone = true
          finishOpeningIfReady()
        }
      }, 3400)
    }
    // Fail cleanly if server confirmation never arrives (network drop / rejection)
    timeoutTimer = setTimeout(() => {
      if (phase === 'opening' && !confirmedCrate) {
        abortOpening(tr('Impossible d’ouvrir le coffre pour le moment. Réessaie.', 'Could not open this lootbox right now. Please try again.'))
      }
    }, 7000)
  }

  const renderHero = (inv: InventorySnapshot): HTMLElement => {
    const unopened = inv.crates.filter((c) => !c.openedAt)
    const nextCrate = unopened[0] ?? null
    const earlyBadge = inv.badges.find((b) => b.id === EARLY_26_BADGE) ?? null
    const reduce = prefersReducedMotion()

    // 1. Opening animation stage (plays real 3D transparent WebM with crisp WebP fallback)
    if (phase === 'opening' && revealedCrate) {
      const def = findBadgeDef(revealedCrate.rewardId)
      const box = el('section', 'lp-hero is-opening')
      const stage = el('div', 'lp-stage')
      stage.append(el('div', 'lp-halo is-burst'))

      const fallbackImg = el('img', 'lp-crate-img is-shaking') as HTMLImageElement
      fallbackImg.src = ASSET_CLOSED
      fallbackImg.alt = def ? tr(def.fr.crateName, def.en.crateName) : 'Rooftop Lootbox'
      stage.append(fallbackImg)

      const video = document.createElement('video')
      video.className = 'lp-unbox-video'
      video.autoplay = true
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      const isEarly26 = revealedCrate.rewardId === EARLY_26_BADGE
      const src = document.createElement('source')
      src.src = isEarly26 ? ASSET_OPEN_WEBM : ASSET_OPEN_EMPTY_WEBM
      src.type = 'video/webm'
      const hideBrokenVideo = (): void => { video.hidden = true }
      src.addEventListener('error', hideBrokenVideo)
      video.append(src)
      let videoStarted = false
      video.addEventListener('playing', () => {
        videoStarted = true
        fallbackImg.hidden = true
      })
      video.addEventListener('ended', () => {
        if (phase === 'opening') {
          animDone = true
          finishOpeningIfReady()
        }
      })
      video.addEventListener('error', hideBrokenVideo)
      stage.append(video)

      // Progressive WebP fallback sequence if browser skips WebM alpha (e.g. Safari)
      clearTimeout(phaseTimer)
      phaseTimer = setTimeout(() => {
        if (!videoStarted && phase === 'opening') {
          fallbackImg.classList.remove('is-shaking')
          fallbackImg.src = ASSET_CRACKED
          clearTimeout(phaseTimer)
          phaseTimer = setTimeout(() => {
            if (!videoStarted && phase === 'opening') {
              fallbackImg.src = isEarly26 ? ASSET_OPEN : ASSET_OPEN_EMPTY
              fallbackImg.classList.add('is-burst')
            }
          }, 550)
        }
      }, 600)

      const copy = el('div', 'lp-hero-copy')
      copy.append(
        el('span', 'lp-kicker is-gold', tr('Ouverture en cours…', 'Opening crate…')),
        el('h2', 'lp-hero-title', def ? tr(def.fr.crateName, def.en.crateName) : 'Rooftop Lootbox'),
        el('p', 'lp-hero-sub', tr('Déverrouillage de ta récompense collector.', 'Unlocking your collector reward.')),
      )
      box.append(stage, copy)
      return box
    }

    // 2. Celebratory Revealed stage!
    if (phase === 'revealed' && revealedCrate) {
      const def = findBadgeDef(revealedCrate.rewardId)
      const box = el('section', 'lp-hero is-revealed')
      const stage = el('div', 'lp-stage')
      stage.append(el('div', 'lp-halo is-gold'))

      const isEarly26 = revealedCrate.rewardId === EARLY_26_BADGE
      const openBg = el('img', 'lp-crate-img is-open-done') as HTMLImageElement
      openBg.src = isEarly26 ? ASSET_OPEN : ASSET_OPEN_EMPTY
      openBg.alt = ''
      stage.append(openBg)
      if (!isEarly26) {
        const stageBadge = el('img', 'lp-stage-badge') as HTMLImageElement
        stageBadge.src = badgeAssetFor(revealedCrate.rewardId, !reduce)
        stageBadge.alt = def?.name ?? 'Rooftop Badge'
        stageBadge.width = 76
        stageBadge.height = 76
        stage.append(stageBadge)
      }

      const copy = el('div', 'lp-hero-copy')
      const kicker = el('span', 'lp-kicker is-gold')
      kicker.innerHTML = `${icon('sparkles')}<span>${tr('Objet obtenu !', 'Unlocked!')}</span>`

      const hasChatStyle = revealedCrate.rewardId === O4B_BADGE || revealedCrate.rewardId === WEREWOLF_BADGE
      const rewardId = revealedCrate.rewardId
      const worn = inv.badges.find((one) => one.id === rewardId)?.equipped !== false

      const acts = el('div', 'lp-hero-acts')
      const nextBtn = textButton('b b-main lp-btn', unopened.length > 0 ? tr(`Ouvrir le suivant (${unopened.length})`, `Open next (${unopened.length})`) : tr('Voir ma collection', 'View collection'), () => {
        clearTimers()
        phase = 'idle'
        revealedCrate = null
        renderedSig = ''
        paint()
      })
      const wear = textButton('b b-soft lp-btn lp-wear-btn', worn ? tr('Masquer du profil', 'Hide on profile') : tr('Équiper sur mon profil', 'Equip on profile'), () => {
        if (!deps.onToggleBadge(rewardId, !worn)) deps.onToast?.(tr('Hors ligne · impossible de mettre à jour ton badge.', 'Offline · could not update your badge right now.'))
      })
      acts.append(nextBtn, wear)

      copy.append(
        kicker,
        el('h2', 'lp-hero-title', def?.name ?? "Early Adopter '26"),
        el('p', 'lp-hero-sub', !worn ? tr('Masqué', 'Hidden')
          : hasChatStyle ? tr('Badge équipé automatiquement · Style de chat débloqué', 'Badge equipped automatically · Chat style unlocked')
            : tr('Badge équipé sur ton profil.', 'Badge equipped on your profile.')),
        acts,
      )
      box.append(stage, copy)
      return box
    }

    // 3. Ready-to-open Crate stage!
    if (nextCrate) {
      const def = findBadgeDef(nextCrate.rewardId)
      const box = el('section', 'lp-hero is-ready')
      const stage = el('button', 'lp-stage lp-stage-btn') as HTMLButtonElement
      stage.type = 'button'
      stage.setAttribute('aria-label', tr('Ouvrir le coffre', 'Open lootbox'))
      stage.append(el('div', 'lp-halo is-gold'))
      const img = el('img', 'lp-crate-img is-floating') as HTMLImageElement
      img.src = ASSET_CLOSED
      img.alt = def ? tr(def.fr.crateName, def.en.crateName) : 'Rooftop Lootbox'
      stage.append(img)
      stage.addEventListener('click', () => startOpening(nextCrate))

      const copy = el('div', 'lp-hero-copy')
      const kicker = el('span', 'lp-kicker is-gold')
      kicker.innerHTML = `${icon('sparkles')}<span>${unopened.length > 1 ? tr(`${unopened.length} coffres à ouvrir`, `${unopened.length} crates ready`) : tr('1 coffre à ouvrir', '1 crate ready')}</span>`

      const acts = el('div', 'lp-hero-acts')
      const openBtn = iconTextButton('b b-main lp-btn lp-open-btn', 'sparkles', tr('Ouvrir le coffre', 'Open lootbox'), () => startOpening(nextCrate))
      acts.append(openBtn)

      copy.append(
        kicker,
        el('h2', 'lp-hero-title', def ? tr(def.fr.crateName, def.en.crateName) : tr('Coffre Rooftop', 'Rooftop Lootbox')),
        el('p', 'lp-hero-sub', def ? tr(def.fr.crateSubtitle, def.en.crateSubtitle) : ''),
        acts,
      )
      box.append(stage, copy)
      return box
    }

    // 4. Zero unopened crates — either charging towards Early Adopter '26, or already collected!
    if (!earlyBadge && Date.now() < EARLY_26_CUTOFF_MS) {
      const def = findBadgeDef(EARLY_26_BADGE)!
      const pct = Math.min(100, Math.round((inv.early26VoiceMs / EARLY_26_VOICE_MS) * 100))
      const box = el('section', 'lp-hero is-locked')
      const stage = el('div', 'lp-stage')
      stage.append(el('div', 'lp-halo'))
      const img = el('img', 'lp-crate-img is-dim') as HTMLImageElement
      img.src = ASSET_CLOSED
      img.alt = tr(def.fr.crateName, def.en.crateName)
      stage.append(img)

      const copy = el('div', 'lp-hero-copy')
      copy.append(
        el('span', 'lp-kicker', tr('Coffre à débloquer · 2026', 'Crate to unlock · 2026')),
        el('h2', 'lp-hero-title', tr(def.fr.crateName, def.en.crateName)),
        el('p', 'lp-hero-sub', tr(def.fr.requirement, def.en.requirement)),
      )

      const prog = el('div', 'lp-prog')
      const progTop = el('div', 'lp-prog-top')
      progTop.append(
        el('span', '', tr('Progression en vocal à deux', 'Voice time together')),
        el('strong', '', `${fmtMinutes(inv.early26VoiceMs)} / 10:00`),
      )
      const track = el('div', 'lp-prog-track')
      const fill = el('div', 'lp-prog-fill')
      fill.style.width = `${pct}%`
      track.append(fill)
      prog.append(progTop, track)

      const acts = el('div', 'lp-hero-acts')
      const hubBtn = textButton('b b-main lp-btn', tr('Rejoindre un salon vocal', 'Join a voice room'), () => deps.onJoinHub())
      acts.append(hubBtn)

      copy.append(prog, acts)
      box.append(stage, copy)
      return box
    }

    const hasOpenedHistory = inv.crates.some((c) => c.openedAt) || inv.badges.length > 0
    const empty = el('section', 'lp-empty-crates')
    const ico = el('span', 'lp-empty-ico')
    ico.innerHTML = icon('chest')
    const txt = el('div', 'lp-empty-txt')
    txt.append(
      el('strong', '', tr('Aucun coffre en attente', 'No crates waiting')),
      el(
        'span',
        '',
        hasOpenedHistory
          ? tr('Tous tes coffres ont été ouverts. Tes récompenses sont dans ton inventaire ci-dessous.', 'All your crates are open. Your unlocked rewards live in your inventory below.')
          : tr('De nouveaux coffres Rooftop arriveront lors des prochains événements.', 'New Rooftop lootboxes will drop during upcoming community events.'),
      ),
    )
    empty.append(ico, txt)
    return empty
  }

  const renderCollection = (inv: InventorySnapshot): HTMLElement => {
    const sec = el('section', 'lp-section')
    const visibleCatalog = BADGE_CATALOG.filter((def) => !def.retired
      || inv.badges.some((b) => b.id === def.id)
      || inv.crates.some((c) => c.rewardId === def.id && !c.openedAt))
    const ownedCount = inv.badges.filter((b) => visibleCatalog.some((d) => d.id === b.id)).length
    const totalCount = visibleCatalog.length
    const head = el('div', 'lp-sec-head')
    head.append(
      el('h3', 'lp-sec-title', tr('Badges à collectionner', 'Collectible badges')),
      el('span', 'lp-sec-count', `${ownedCount} / ${totalCount}`),
    )
    const grid = el('div', 'lp-grid')
    const reduce = prefersReducedMotion()

    for (const def of visibleCatalog) {
      const owned = inv.badges.find((b) => b.id === def.id) ?? null
      const pendingCrate = inv.crates.find((c) => c.rewardId === def.id && !c.openedAt) ?? null
      const isO4b = def.id === O4B_BADGE
      const isWolf = def.id === WEREWOLF_BADGE
      const card = el('article', `lp-badge-card${owned ? ' is-owned' : pendingCrate ? ' is-ready' : ' is-locked'}`)

      const art = el('div', `lp-badge-art${isO4b ? ' is-o4b' : isWolf ? ' is-wolf' : ''}`)
      const bImg = el('img', 'lp-badge-img') as HTMLImageElement
      bImg.src = badgeAssetFor(def.id, !reduce)
      bImg.alt = def.name
      bImg.width = 56
      bImg.height = 56
      art.append(bImg)

      const topRow = el('div', 'lp-badge-top')
      topRow.append(
        el(
          'span',
          `lp-rarity ${isO4b ? 'is-o4b' : isWolf ? 'is-wolf' : 'is-collector'}`,
          isO4b
            ? tr('Collector · Out 4 Blood', 'Collector · Out 4 Blood')
            : isWolf
              ? tr('Collector · Werewolf', 'Collector · Werewolf')
              : tr('Collector · 2026', 'Collector · 2026'),
        ),
        owned
          ? el('span', `lp-status${owned.equipped ? ' is-on' : ''}`, owned.equipped ? tr('Équipé', 'Equipped') : tr('Masqué', 'Hidden'))
          : pendingCrate
            ? el('span', 'lp-status is-crate', tr('Dans ton coffre', 'In your crate'))
            : el('span', 'lp-status is-lock', tr('Bientôt disponible', 'Coming soon')),
      )

      const body = el('div', 'lp-badge-body')
      body.append(
        topRow,
        el('strong', 'lp-badge-name', def.name),
        el('p', 'lp-badge-desc', tr(def.fr.description, def.en.description)),
      )

      const foot = el('div', 'lp-badge-foot')
      if (owned) {
        const when = fmtDate(owned.earnedAt, deps.lang())
        if (when) foot.append(el('span', 'lp-badge-date', tr(`Débloqué le ${when}`, `Unlocked ${when}`)))
        const toggle = textButton(`b b-sm ${owned.equipped ? 'b-soft' : 'b-main'} lp-equip-btn`, owned.equipped ? tr('Masquer du profil', 'Hide on profile') : tr('Équiper sur mon profil', 'Equip on profile'), () => {
          const ok = deps.onToggleBadge(def.id, !owned.equipped)
          if (!ok) {
            deps.onToast?.(tr('Hors ligne · impossible de mettre à jour ton badge.', 'Offline · could not update your badge right now.'))
          }
        })
        foot.append(toggle)
      } else if (pendingCrate) {
        foot.append(el('span', 'lp-badge-date', tr('Coffre gagné !', 'Crate earned!')))
        const openBtn = textButton('b b-main b-sm lp-equip-btn', tr('Ouvrir le coffre', 'Open lootbox'), () => {
          host.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
          startOpening(pendingCrate)
        })
        foot.append(openBtn)
      } else if (Date.now() >= EARLY_26_CUTOFF_MS) {
        foot.append(el('span', 'lp-badge-date', tr('Édition 2026 clôturée', '2026 edition closed')))
      } else {
        const pct = Math.min(100, Math.round((inv.early26VoiceMs / EARLY_26_VOICE_MS) * 100))
        foot.append(el('span', 'lp-badge-date', `${fmtMinutes(inv.early26VoiceMs)} / 10:00 · ${pct}%`))
      }

      card.append(art, body, foot)
      grid.append(card)
    }

    // Two honest upcoming mystery slots showing the collection shelf without fake unlock promises
    const upcomingSlots = [
      {
        frTitle: 'Prochain drop',
        enTitle: 'Next drop',
        frDesc: 'De nouveaux badges à collectionner arrivent dans de futurs coffres Rooftop.',
        enDesc: 'New collectible badges are coming in future Rooftop lootboxes.',
      },
      {
        frTitle: 'Édition future',
        enTitle: 'Future edition',
        frDesc: 'Déblocable en passant du temps sur Rooftop lors des prochains événements.',
        enDesc: 'Unlockable by hanging out on Rooftop during upcoming community events.',
      },
    ]
    for (const slot of upcomingSlots) {
      const card = el('article', 'lp-badge-card is-mystery')
      const art = el('div', 'lp-badge-art is-mystery')
      art.innerHTML = icon('lock')
      const body = el('div', 'lp-badge-body')
      const topRow = el('div', 'lp-badge-top')
      topRow.append(el('span', 'lp-rarity', tr('Bientôt', 'Coming soon')))
      body.append(
        topRow,
        el('strong', 'lp-badge-name', tr(slot.frTitle, slot.enTitle)),
        el('p', 'lp-badge-desc', tr(slot.frDesc, slot.enDesc)),
      )
      card.append(art, body)
      grid.append(card)
    }

    sec.append(head, grid)
    return sec
  }

  const paint = (): void => {
    host.hidden = !opened
    if (!opened) return
    const inv = deps.inventory()
    // Keep the active unboxing video mounted while server inventory confirmations stream in.
    if (phase === 'opening') {
      const mountSig = `${deps.lang()}:${openingCrateId ?? ''}`
      if (mountSig === openingMountedSig) return
      openingMountedSig = mountSig
    } else {
      openingMountedSig = ''
    }
    const sig = JSON.stringify([deps.lang(), phase, openingCrateId, revealedCrate?.id ?? '', inv])
    if (sig === renderedSig) return
    renderedSig = sig

    const wrap = el('div', 'lp-wrap')
    const head = el('header', 'lp-head')
    const titles = el('div', 'lp-head-titles')
    titles.append(
      el('h1', 'lp-title', tr('Inventaire & Loots', 'Loot & Inventory')),
      el('p', 'lp-sub', tr('Ouvre tes coffres Rooftop et retrouve tous tes badges à collectionner.', 'Open your Rooftop lootboxes and manage your collectible badges.')),
    )
    const pills = el('div', 'lp-head-pills')
    const unopenedCount = inv.crates.filter((c) => !c.openedAt).length
    if (unopenedCount > 0) {
      pills.append(el('span', 'lp-pill is-gold', unopenedCount === 1 ? tr('1 coffre à ouvrir', '1 crate to open') : tr(`${unopenedCount} coffres à ouvrir`, `${unopenedCount} crates to open`)))
    }
    const visibleCount = BADGE_CATALOG.filter((def) => !def.retired
      || inv.badges.some((b) => b.id === def.id)
      || inv.crates.some((c) => c.rewardId === def.id && !c.openedAt)).length
    const visibleOwnedCount = inv.badges.filter((b) => BADGE_CATALOG.some((def) => def.id === b.id && (!def.retired
      || inv.badges.some((o) => o.id === def.id)
      || inv.crates.some((c) => c.rewardId === def.id && !c.openedAt)))).length
    pills.append(el('span', 'lp-pill', tr(`${visibleOwnedCount} / ${visibleCount} ${visibleCount > 1 ? 'badges' : 'badge'}`, `${visibleOwnedCount} / ${visibleCount} ${visibleCount > 1 ? 'badges' : 'badge'}`)))
    head.append(titles, pills)

    const prevScroll = host.clientHeight > 0 ? host.scrollTop : 0
    wrap.append(head, renderHero(inv), renderCollection(inv))
    host.replaceChildren(wrap)
    if (prevScroll > 0) host.scrollTop = Math.min(prevScroll, Math.max(0, host.scrollHeight - host.clientHeight))
  }

  const resetState = (): void => {
    clearTimers()
    opened = false
    phase = 'idle'
    openingCrateId = null
    revealedCrate = null
    confirmedCrate = null
    animDone = false
    openingMountedSig = ''
    renderedSig = ''
    host.hidden = true
  }

  return {
    open(): void {
      const entering = !opened
      opened = true
      if (entering) {
        deps.onRefresh()
        host.scrollTop = 0
      }
      renderedSig = ''
      paint()
      if (entering) host.scrollTop = 0
      deps.onChange()
    },
    close(): void {
      if (!opened) return
      resetState()
      deps.onChange()
    },
    reset(): void {
      const wasOpen = opened
      resetState()
      if (wasOpen) deps.onChange()
    },
    isOpen(): boolean {
      return opened
    },
    handleOpened(crate: LootCrate): void {
      if (!opened || phase !== 'opening' || openingCrateId !== crate.id) return
      confirmedCrate = crate
      finishOpeningIfReady()
    },
    paint,
  }
}
