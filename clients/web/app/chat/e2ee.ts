/**
 * Web UI integration for Post-Quantum E2EE Messaging, Account Key Vault,
 * Client-Side Encrypted Attachments, and On-Device Decrypted Search.
 *
 * Zero external SaaS dependencies: derives all keys strictly from the connected server origin,
 * so official hosted and self-hosted servers work identically.
 */

import {
  canonicalDmConvKey,
  channelMlsScope,
  dmMlsScope,
  type E2eeAttachmentDescriptor,
  type E2eeDecryptedMessage,
  type EncryptedMessageEnvelope,
} from '../../../../shared/e2ee'
import { isGroupId, SUPPORT_BOT_ID, type Note } from '../../../../shared/home'
import {
  type Channel,
  type FileRef,
  type Message,
  UPLOAD_E2EE_MAX,
  UPLOAD_MAX,
} from '../../../../shared/protocol'
import type { MessagePersona } from '../../../../shared/profiles'
import type { SearchSort } from '../../../../shared/search'
import { icon } from '../../icons'
import { type Appearance, cleanAppearance, personaOfAppearance } from '../../runtime/crypto/appearance'
import { DmE2eeController, type DmE2eeSessionInfo, type E2eeUnreadableReason } from '../../runtime/crypto/dm-e2ee'
import { canPasskey } from '../../runtime/passkey'
import { prepare, replaceFileExtensionForMime } from '../../runtime/pictures'
import { seals } from '../../runtime/seal'
import { lang, t } from '../../words'
import { addresses, make, net, probeVideoMeta, type StagedFile } from '../core'
import { applySettingsSection, home, menu, paint, paintDmDock, setPrefs, showNoticeToast, tr } from '../index'

let uiRev = 0
let wipingForLogout = false
let loggedOut = false
let listenersBound = false
let homeCtrl: DmE2eeController | null = null
let homeCtrlKey = ''
let homeStartFailed = false
let homeStartExhausted = false
let homeStartAttempts = 0
let homeRetryTimer: ReturnType<typeof setTimeout> | null = null
let placeCtrl: DmE2eeController | null = null
let placeCtrlKey = ''
let placeCtrlNet: typeof net.current | null = null
let placeStartFailed = false
let placeStartExhausted = false
let placeStartAttempts = 0
let placeRetryTimer: ReturnType<typeof setTimeout> | null = null
let placeCtrlUnsub: (() => void) | null = null
let attachmentRetryTimer: ReturnType<typeof setTimeout> | null = null
const MAX_START_RETRIES = 6
/** Active in-flight Home/Place E2EE ops per controller so switching accounts/spaces defers disposal cleanly. */
const homeInFlightOps = new WeakMap<DmE2eeController, number>()
const retiredHomeControllers = new Set<DmE2eeController>()
const placeInFlightOps = new WeakMap<DmE2eeController, number>()
const retiredPlaceControllers = new Map<DmE2eeController, () => void>()

function beginHomeOp(ctrl: DmE2eeController): void {
  homeInFlightOps.set(ctrl, (homeInFlightOps.get(ctrl) ?? 0) + 1)
}

function endHomeOp(ctrl: DmE2eeController): void {
  const next = Math.max(0, (homeInFlightOps.get(ctrl) ?? 1) - 1)
  if (next === 0) {
    homeInFlightOps.delete(ctrl)
    if (retiredHomeControllers.delete(ctrl)) {
      ctrl.dispose()
    }
  } else {
    homeInFlightOps.set(ctrl, next)
  }
}

function beginPlaceOp(ctrl: DmE2eeController): void {
  placeInFlightOps.set(ctrl, (placeInFlightOps.get(ctrl) ?? 0) + 1)
}

function endPlaceOp(ctrl: DmE2eeController): void {
  const next = Math.max(0, (placeInFlightOps.get(ctrl) ?? 1) - 1)
  if (next === 0) {
    placeInFlightOps.delete(ctrl)
    const cleanup = retiredPlaceControllers.get(ctrl)
    if (cleanup) {
      retiredPlaceControllers.delete(ctrl)
      cleanup()
    }
  } else {
    placeInFlightOps.set(ctrl, next)
  }
}
/** Active decrypted attachment descriptors keyed by `${origin}|${fileId}` so servers never collide. */
const activeDescriptors = new Map<string, { ctrl: DmE2eeController; desc: E2eeAttachmentDescriptor }>()
/** Tracks attachment keys that failed decryption with a retry TTL so transient outages recover cleanly. */
const failedAttachments = new Map<string, number>()
const FAILED_ATTACHMENT_TTL_MS = 30_000
/** Last decrypted attachment list per message (`scope:msgId`) so editing an E2EE message preserves its attachments. */
const lastAttachmentsByMsg = new Map<string, E2eeAttachmentDescriptor[]>()
/** How each decrypted message looks (`scope:msgId`), so editing it does not take its style away. */
const lastLookByMsg = new Map<string, Appearance>()
/** Tracks message keys decrypted in this session so editing never silently drops un-decrypted attachments. */
const decryptedMsgKeys = new Set<string>()
/** Real-time message keys arriving live over WebSocket (enforce strict live revocation checks via `decryptMessageLive`). */
const liveMsgKeys = new Set<string>()
const MAX_LIVE_MSG_KEYS = 4_000
function markLiveMsg(scope: string, msgId: number): void {
  if (!scope || msgId <= 0) return
  if (liveMsgKeys.size >= MAX_LIVE_MSG_KEYS) {
    const oldest = liveMsgKeys.keys().next().value
    if (oldest !== undefined) liveMsgKeys.delete(oldest)
  }
  liveMsgKeys.add(`${scope}:${msgId}`)
}
/** Per-rendered-message unreadable classification so chat lines render honest vector notices & unlock CTAs. */
const unreadableReasonByMsg = new WeakMap<Message, E2eeUnreadableReason>()

export function e2eeUnreadableReasonFor(msg: Message): E2eeUnreadableReason | null {
  return unreadableReasonByMsg.get(msg) ?? null
}

export function openE2eeVaultSettings(): void {
  applySettingsSection('account')
  setPrefs(true)
}

const descriptorKey = (origin: string, fileId: string): string => `${origin.trim().toLowerCase()}|${fileId}`

function isAttachmentRetryCoolingDown(dKey: string): boolean {
  const at = failedAttachments.get(dKey)
  if (at === undefined) return false
  if (Date.now() - at >= FAILED_ATTACHMENT_TTL_MS) {
    failedAttachments.delete(dKey)
    return false
  }
  return true
}

function purgeControllerCaches(ctrl: DmE2eeController, originPrefix?: string): void {
  const normPrefix = originPrefix ? `${originPrefix.trim().toLowerCase()}|` : ''
  for (const [k, v] of activeDescriptors) {
    if (v.ctrl === ctrl) {
      activeDescriptors.delete(k)
      failedAttachments.delete(k)
    }
  }
  if (normPrefix) {
    for (const k of failedAttachments.keys()) {
      if (k.startsWith(normPrefix)) failedAttachments.delete(k)
    }
  }
}

const bumpUi = (): void => {
  uiRev += 1
  paint()
  paintDmDock()
}

export const e2eeUiRev = (): number => uiRev

export const dmScopeFor = (target: string): string => {
  const meId = home.owner
  if (!meId || !target) return ''
  return dmMlsScope(home.front || addresses.front, canonicalDmConvKey(meId, target))
}

export const channelScopeFor = (channelId: string): string => {
  if (!net.base || !channelId) return ''
  return channelMlsScope(net.base, channelId)
}

function scheduleAttachmentRetryPaint(): void {
  if (attachmentRetryTimer || wipingForLogout || loggedOut) return
  attachmentRetryTimer = setTimeout(() => {
    attachmentRetryTimer = null
    if (!wipingForLogout && !loggedOut && failedAttachments.size > 0) bumpUi()
  }, FAILED_ATTACHMENT_TTL_MS + 100)
}

function scheduleControllerStartRetry(kind: 'home' | 'place'): void {
  if (wipingForLogout || loggedOut) return
  if (kind === 'home') {
    if (homeRetryTimer) return
    if (homeStartAttempts >= MAX_START_RETRIES) {
      homeStartExhausted = true
      bumpUi()
      return
    }
    const delayMs = Math.min(30_000, 10_000 * 2 ** Math.min(homeStartAttempts, 2))
    homeStartAttempts += 1
    homeRetryTimer = setTimeout(() => {
      homeRetryTimer = null
      const c = homeCtrl
      if (!c || wipingForLogout || loggedOut) return
      void c.start().then(() => {
        if (homeCtrl === c) {
          homeStartFailed = false
          homeStartExhausted = false
          homeStartAttempts = 0
          bumpUi()
        }
      }).catch(() => {
        if (homeCtrl === c) {
          homeStartFailed = true
          scheduleControllerStartRetry('home')
          bumpUi()
        }
      })
    }, delayMs)
  } else {
    if (placeRetryTimer) return
    if (placeStartAttempts >= MAX_START_RETRIES) {
      placeStartExhausted = true
      bumpUi()
      return
    }
    const delayMs = Math.min(30_000, 10_000 * 2 ** Math.min(placeStartAttempts, 2))
    placeStartAttempts += 1
    placeRetryTimer = setTimeout(() => {
      placeRetryTimer = null
      const c = placeCtrl
      if (!c || wipingForLogout || loggedOut) return
      void c.start().then(() => {
        if (placeCtrl === c) {
          placeStartFailed = false
          placeStartExhausted = false
          placeStartAttempts = 0
          bumpUi()
        }
      }).catch(() => {
        if (placeCtrl === c) {
          placeStartFailed = true
          scheduleControllerStartRetry('place')
          bumpUi()
        }
      })
    }, delayMs)
  }
}

function purgeScopePrefix(prefix: string): void {
  for (const k of lastAttachmentsByMsg.keys()) {
    if (k.startsWith(prefix)) lastAttachmentsByMsg.delete(k)
  }
  for (const k of lastLookByMsg.keys()) {
    if (k.startsWith(prefix)) lastLookByMsg.delete(k)
  }
  for (const k of decryptedMsgKeys) {
    if (k.startsWith(prefix)) decryptedMsgKeys.delete(k)
  }
}

/** To read only: the keys in hand stay good through a cut, and what was readable stays so. */
const readingHomeController = (): DmE2eeController | null => ensureHomeController()
  ?? (!wipingForLogout && !loggedOut && home.owner && homeCtrlKey === `${home.front || addresses.front}|${home.owner}` ? homeCtrl : null)

/** Extracts deduplicated human-readable platform labels without ever exposing raw device IDs. */
export function ktDevicePlatformLabels(added: readonly string[]): string[] {
  const out: string[] = []
  for (const entry of added) {
    const lower = entry.toLowerCase()
    const dev = lower.includes(':') ? lower.slice(lower.lastIndexOf(':') + 1) : lower
    let label: string | null = null
    if (dev.startsWith('web-')) label = 'Web'
    else if (dev.startsWith('desktop-')) label = 'Desktop'
    else if (dev.startsWith('ios-')) label = 'iOS'
    else if (dev.startsWith('android-')) label = 'Android'
    if (label && !out.includes(label)) out.push(label)
  }
  return out
}

function disposePlaceControllerIfAny(): void {
  if (!placeCtrl) return
  const prevPlaceCtrl = placeCtrl
  const prevPlaceUnsub = placeCtrlUnsub
  const prevPlaceOrigin = placeCtrlKey.split('|')[0] || ''
  placeCtrl = null
  placeCtrlKey = ''
  placeCtrlNet = null
  placeCtrlUnsub = null
  purgeControllerCaches(prevPlaceCtrl, prevPlaceOrigin)
  purgeScopePrefix('rooftop-ch-v1:')
  const disposePrev = (): void => {
    prevPlaceUnsub?.()
    prevPlaceCtrl.dispose()
  }
  if ((placeInFlightOps.get(prevPlaceCtrl) ?? 0) > 0) {
    retiredPlaceControllers.set(prevPlaceCtrl, disposePrev)
  } else {
    disposePrev()
  }
}

function placeNeedsE2ee(origin: string, channels?: readonly { id: string; encrypted?: boolean }[]): boolean {
  if (!origin) return false
  const list = channels ?? net.channels
  if (list.some((c) => c.encrypted)) return true
  if (loadPinnedEncryptedChannels(origin).size > 0) return true
  return false
}

function ensureHomeController(): DmE2eeController | null {
  if (wipingForLogout || loggedOut || !home.connected || !home.me) return null
  const origin = home.front || addresses.front
  const key = `${origin}|${home.me}`
  if (homeCtrl && homeCtrlKey === key) return homeCtrl
  if (homeCtrl) {
    const prevHome = homeCtrl
    const prevOrigin = homeCtrlKey.split('|')[0] || origin
    purgeControllerCaches(prevHome, prevOrigin)
    purgeScopePrefix('rooftop-dm-v1:')
    if ((homeInFlightOps.get(prevHome) ?? 0) > 0) {
      retiredHomeControllers.add(prevHome)
    } else {
      prevHome.dispose()
    }
  }
  if (homeRetryTimer) {
    clearTimeout(homeRetryTimer)
    homeRetryTimer = null
  }
  homeStartFailed = false
  homeStartExhausted = false
  homeStartAttempts = 0
  homeCtrlKey = key
  const ctrl = new DmE2eeController({
    origin,
    ownerId: home.me,
    withVault: true,
    sendE2ee: (op) => home.e2ee(op),
    uploadEncrypted: (blob, onProgress) => home.uploadEncrypted(blob, onProgress),
    fileUrl: (id) => home.file(id),
    onChange: bumpUi,
    onDeviceNotice: (scope, _target, added) => {
      if (!added.length) return
      const labels = ktDevicePlatformLabels(added)
      const suffix = labels.length ? ` (${labels.join(', ')})` : ''
      const base = scope === 'self'
        ? tr(
            "Un nouvel appareil s'est connecté à ton compte. Si ce n'est pas toi, vérifie tes appareils.",
            "A new device signed in to your account. If it wasn't you, check your devices.",
          )
        : tr(
            'Nouvel appareil ajouté à la conversation chiffrée (clés renouvelées).',
            'New device added to encrypted conversation (keys rotated).',
          )
      showNoticeToast(`${base}${suffix}`, 'info')
    },
    onKtMismatch: (_ownerId, reason) => {
      console.warn('[e2ee/kt] Key Transparency verification failed:', reason)
      showNoticeToast(
        tr(
          'Vérification des clés de chiffrement en échec : contrôle tes appareils connectés.',
          'Encryption key check failed: review your connected devices.',
        ),
        'warn',
        { label: tr('Vérifier les appareils', 'Check devices'), run: () => { setPrefs(true); applySettingsSection('account') } },
        12_000,
      )
    },
  })
  homeCtrl = ctrl
  void ctrl.start().then(() => {
    if (homeCtrl === ctrl) {
      homeStartFailed = false
      homeStartExhausted = false
      homeStartAttempts = 0
      bumpUi()
    }
  }).catch((err) => {
    console.warn('[e2ee/home] bootstrap failed:', err)
    if (homeCtrl === ctrl) {
      homeStartFailed = true
      scheduleControllerStartRetry('home')
      bumpUi()
    }
  })
  return ctrl
}

function ensurePlaceControllerWithNet(): { ctrl: DmE2eeController; boundNet: typeof net.current; origin: string } | null {
  if (wipingForLogout || loggedOut || net.status !== 'online') return null
  const boundNet = net.current
  const boundOrigin = boundNet.base
  const boundMe = boundNet.me
  if (!boundOrigin || !boundMe) return null
  const key = `${boundOrigin}|${boundMe}`
  if (placeCtrl && placeCtrlKey === key && placeCtrlNet === boundNet) {
    return { ctrl: placeCtrl, boundNet, origin: boundOrigin }
  }
  const prevPlaceCtrl = placeCtrl
  const prevPlaceUnsub = placeCtrlUnsub
  const prevPlaceOrigin = placeCtrlKey.split('|')[0] || boundOrigin
  placeCtrlUnsub = null
  if (prevPlaceCtrl) {
    purgeControllerCaches(prevPlaceCtrl, prevPlaceOrigin)
    purgeScopePrefix('rooftop-ch-v1:')
    const disposePrev = (): void => {
      prevPlaceUnsub?.()
      prevPlaceCtrl.dispose()
    }
    if ((placeInFlightOps.get(prevPlaceCtrl) ?? 0) > 0) {
      // Defer unsub + dispose until active channel send/upload/edit settles so server acks/commits are never dropped.
      retiredPlaceControllers.set(prevPlaceCtrl, disposePrev)
    } else {
      disposePrev()
    }
  }
  if (placeRetryTimer) {
    clearTimeout(placeRetryTimer)
    placeRetryTimer = null
  }
  placeStartFailed = false
  placeStartExhausted = false
  placeStartAttempts = 0
  placeCtrlKey = key
  placeCtrlNet = boundNet
  const ctrl = new DmE2eeController({
    origin: boundOrigin,
    ownerId: boundMe,
    withVault: false,
    sendE2ee: (op) =>
      op.op === 'vault_get' || op.op === 'vault_put' ? false : boundNet.e2ee(op),
    uploadEncrypted: (blob, onProgress) => boundNet.uploadEncrypted(blob, onProgress),
    fileUrl: (id) => boundNet.file(id),
    onChange: bumpUi,
    onDeviceNotice: (scope, _target, added) => {
      if (!added.length) return
      // Place servers register an independent per-origin device key on first visit; when Home
      // is active, Home is the single account sign-in authority so Place self-KT notices never
      // spam duplicate alerts. Tamper alerts (`onKtMismatch`) remain loud everywhere.
      if (scope === 'self' && homeCtrl) return
      const labels = ktDevicePlatformLabels(added)
      const suffix = labels.length ? ` (${labels.join(', ')})` : ''
      const base = tr(
        'Nouvel appareil ajouté à la conversation chiffrée (clés renouvelées).',
        'New device added to encrypted conversation (keys rotated).',
      )
      showNoticeToast(`${base}${suffix}`, 'info')
    },
    onKtMismatch: (_ownerId, reason) => {
      console.warn('[e2ee/place/kt] Key Transparency verification failed:', reason)
      showNoticeToast(
        tr(
          'Vérification des clés de chiffrement en échec : contrôle tes appareils connectés.',
          'Encryption key check failed: review your connected devices.',
        ),
        'warn',
        { label: tr('Vérifier les appareils', 'Check devices'), run: () => { setPrefs(true); applySettingsSection('account') } },
        12_000,
      )
    },
  })
  placeCtrl = ctrl
  // Bind directly to `boundNet` so ops/acks for this space are never dropped if the user switches spaces mid-flight.
  placeCtrlUnsub = boundNet.onE2ee((op) => {
    ctrl.handleServerOp(op)
  })
  void ctrl.start().then(() => {
    if (placeCtrl === ctrl) {
      placeStartFailed = false
      placeStartExhausted = false
      placeStartAttempts = 0
      bumpUi()
    }
  }).catch((err) => {
    console.warn('[e2ee/place] bootstrap failed:', err)
    if (placeCtrl === ctrl) {
      placeStartFailed = true
      scheduleControllerStartRetry('place')
      bumpUi()
    }
  })
  return { ctrl, boundNet, origin: boundOrigin }
}

function ensurePlaceController(): DmE2eeController | null {
  return ensurePlaceControllerWithNet()?.ctrl ?? null
}

export const activeHomeE2ee = (): DmE2eeController | null => homeCtrl
export const activePlaceE2ee = (): DmE2eeController | null => placeCtrl

/** Bind incoming E2EE server frames & reconnect handlers explicitly from `start.ts` (zero top-level TDZ). */
export function initE2eeListeners(): void {
  if (listenersBound) return
  listenersBound = true
  seals.dm = sealDmText
  seals.room = sealRoomText
  home.onWelcome(() => {
    // Only a fresh authenticated Home welcome resets the logout guard (never paint() during logout).
    if (!wipingForLogout) loggedOut = false
    failedAttachments.clear()
    if (homeRetryTimer) {
      clearTimeout(homeRetryTimer)
      homeRetryTimer = null
    }
    homeStartFailed = false
    homeStartExhausted = false
    homeStartAttempts = 0
    const had = Boolean(homeCtrl && homeCtrlKey === `${home.front || addresses.front}|${home.me}`)
    const ctrl = ensureHomeController()
    if (had && ctrl) {
      if (ctrl.isReady) {
        void ctrl.onReconnect()
      } else {
        void ctrl.start().then(() => {
          if (homeCtrl === ctrl) {
            homeStartFailed = false
            homeStartExhausted = false
            homeStartAttempts = 0
            bumpUi()
          }
        }).catch(() => {
          if (homeCtrl === ctrl) {
            homeStartFailed = true
            scheduleControllerStartRetry('home')
            bumpUi()
          }
        })
      }
    }
  })
  home.onE2ee((op) => {
    ensureHomeController()?.handleServerOp(op)
  })
  net.onE2ee((op) => {
    if (!placeCtrl) {
      ensurePlaceController()?.handleServerOp(op)
    }
  })
  home.onNote((other, note) => {
    markLiveMsg(dmScopeFor(other), note.id)
  })
  home.onEdited((other, note) => {
    markLiveMsg(dmScopeFor(other), note.id)
  })
  home.setDmToggleVerifier(async (target, by, enabled, proof) => {
    if (!proof?.deviceId || typeof proof.ts !== 'number' || !proof.sig) return false
    // Reject wildly stale or future-dated toggle proofs (> 24h clock skew).
    if (Math.abs(Date.now() - proof.ts) > 24 * 60 * 60 * 1000) return false
    const ctrl = ensureHomeController()
    const scope = dmScopeFor(target)
    if (!ctrl || !scope) return false
    if (!ctrl.isReady) {
      try { await ctrl.start() } catch { return false }
    }
    if (ctrl.verifyDmToggle(scope, by, proof.deviceId, enabled, proof.ts, proof.sig)) {
      return true
    }
    // If no active MLS group existed yet on this device, verify `by`'s device key via Key Transparency and retry once.
    const kt = await ctrl.verifyOwnerKt(by)
    if (kt.status !== 'verified') return false
    return ctrl.verifyDmToggle(scope, by, proof.deviceId, enabled, proof.ts, proof.sig)
  })
  home.onDmE2eeDowngradeBlocked(() => {
    showNoticeToast(
      tr(
        'Alerte sécurité : tentative non signée ou rejouée de désactiver le chiffrement bloquée.',
        'Security alert: unsigned or replayed attempt to disable encryption was blocked.',
      ),
      'warn',
    )
    bumpUi()
  })
  home.onDmE2ee((target, enabled, by) => {
    bumpUi()
    if (enabled && by === home.me && canEnableDmE2ee(target)) {
      const ctrl = ensureHomeController()
      const scope = dmScopeFor(target)
      if (ctrl && scope) {
        void ctrl.start().then(() => ctrl.ensureSession(scope, target, { requireE2ee: true })).catch(() => { /* retried on send */ })
      }
    }
  })
  net.on((msg) => {
    if (msg.t === 'message') {
      markLiveMsg(channelScopeFor(msg.message.channel), msg.message.id)
    } else if (msg.t === 'edited') {
      markLiveMsg(channelScopeFor(msg.message.channel), msg.message.id)
    }
    if (msg.t === 'welcome') {
      pinEncryptedChannels(net.base, msg.channels)
    } else if (msg.t === 'channels') {
      pinEncryptedChannels(net.base, msg.channels)
      if (placeNeedsE2ee(net.base, msg.channels) && !placeCtrl) {
        ensurePlaceController()
      }
    }
    if (msg.t === 'welcome') {
      if (!wipingForLogout && home.connected) loggedOut = false
      failedAttachments.clear()
      if (placeRetryTimer) {
        clearTimeout(placeRetryTimer)
        placeRetryTimer = null
      }
      placeStartFailed = false
      placeStartExhausted = false
      placeStartAttempts = 0
      if (!placeNeedsE2ee(net.base, msg.channels)) {
        disposePlaceControllerIfAny()
        return
      }
      const had = Boolean(placeCtrl && placeCtrlKey === `${net.base}|${net.me}`)
      const ctrl = ensurePlaceController()
      if (had && ctrl) {
        if (ctrl.isReady) {
          void ctrl.onReconnect()
        } else {
          void ctrl.start().then(() => {
            if (placeCtrl === ctrl) {
              placeStartFailed = false
              placeStartExhausted = false
              placeStartAttempts = 0
              bumpUi()
            }
          }).catch(() => {
            if (placeCtrl === ctrl) {
              placeStartFailed = true
              scheduleControllerStartRetry('place')
              bumpUi()
            }
          })
        }
      }
    }
  })
}

function descriptorToFileRef(att: E2eeAttachmentDescriptor): FileRef {
  return {
    id: att.id,
    type: att.mime || 'application/octet-stream',
    width: att.width ?? 0,
    height: att.height ?? 0,
    name: att.name,
    size: att.size,
    ...(att.spoiler ? { spoiler: true as const } : {}),
    ...(att.alt ? { alt: att.alt } : {}),
    encrypted: true as const,
  }
}

function unreadablePlainText(reason: E2eeUnreadableReason): string {
  switch (reason) {
    case 'syncing':
      return tr('🔒 Synchronisation des clés en cours…', '🔒 Syncing encryption keys…')
    case 'pre_join_vault_locked':
      return tr(
        '🔒 Envoyé depuis un autre appareil avant l’ajout de celui-ci. Déverrouille ton coffre dans Paramètres > Compte avec ta clé de récupération pour lire l’historique.',
        '🔒 Sent from another device before this one was added. Unlock your key vault in Settings > Account with your recovery key to read older messages.',
      )
    case 'pre_join_no_key':
      return tr(
        '🔒 Envoyé depuis un autre appareil avant l’ajout de celui-ci (clé d’historique absente du coffre).',
        '🔒 Sent from another device before this one was added (history key not in vault).',
      )
    case 'waiting_for_peer_invite':
      return tr(
        '🔒 En attente d’une clé d’un autre appareil ou membre en ligne.',
        '🔒 Waiting for a key from another online device or member.',
      )
    case 'store_unavailable':
      return tr(
        '🔒 Clés chiffrées indisponibles : recharge la page ou réessaie dans Paramètres > Compte.',
        '🔒 Encrypted keys unavailable: reload the page or retry in Settings > Account.',
      )
  }
}

function applyDecrypted(
  ctrl: DmE2eeController | null,
  origin: string,
  scope: string,
  msg: Message,
  dec: E2eeDecryptedMessage | null,
): Message {
  if (!msg.e2ee) return msg
  if (!dec) {
    const isDm = scope.startsWith('rooftop-dm-v1:')
    const startFailed = isDm ? homeStartFailed : placeStartFailed
    const startExhausted = isDm ? homeStartExhausted : placeStartExhausted
    const reason: E2eeUnreadableReason = startExhausted
      ? 'store_unavailable'
      : startFailed || !ctrl || !scope
        ? 'syncing'
        : ctrl.classifyUnreadable(scope, msg.e2ee.epoch)
    const next: Message = {
      ...msg,
      text: unreadablePlainText(reason),
      files: undefined,
    }
    unreadableReasonByMsg.set(next, reason)
    return next
  }
  const atts = dec.attachments ?? []
  decryptedMsgKeys.add(`${scope}:${msg.id}`)
  const look = cleanAppearance(dec.appearance)
  if (look) lastLookByMsg.set(`${scope}:${msg.id}`, look)
  else lastLookByMsg.delete(`${scope}:${msg.id}`)
  if (atts.length) {
    lastAttachmentsByMsg.set(`${scope}:${msg.id}`, atts)
    if (ctrl) {
      for (const att of atts) {
        const dKey = descriptorKey(origin, att.id)
        activeDescriptors.set(dKey, { ctrl, desc: att })
        if (!ctrl.cachedAttachmentUrl(att) && !isAttachmentRetryCoolingDown(dKey)) {
          void ctrl.decryptAttachmentUrl(att).then((u) => {
            if (!u) {
              failedAttachments.set(dKey, Date.now())
              scheduleAttachmentRetryPaint()
            } else {
              failedAttachments.delete(dKey)
              bumpUi()
            }
          }).catch(() => {
            failedAttachments.set(dKey, Date.now())
            scheduleAttachmentRetryPaint()
          })
        }
      }
    }
  }
  return {
    ...msg,
    text: dec.text,
    persona: personaOfAppearance(look),
    ...(atts.length ? { files: atts.map(descriptorToFileRef) } : { files: undefined }),
  }
}

/** Decrypt a DM/Group Note into a display-ready `Message` (blocks live plaintext injection when E2EE is active). */
export function decryptDmMessageForUi(other: string, base: Message, rawNote: Note): Message {
  const scope = dmScopeFor(other)
  if (!rawNote.e2ee) {
    if (!rawNote.system && !rawNote.call && scope && home.isDmE2eeEnabled(other) && liveMsgKeys.has(`${scope}:${rawNote.id}`)) {
      return {
        ...base,
        text: tr(
          'Message non chiffré bloqué dans cette conversation chiffrée.',
          'Unencrypted message blocked in this encrypted conversation.',
        ),
        files: undefined,
      }
    }
    return base
  }
  const ctrl = readingHomeController()
  const origin = home.front || addresses.front
  if (!scope || !ctrl) return applyDecrypted(ctrl, origin, scope, { ...base, e2ee: rawNote.e2ee }, null)
  const dec = ctrl.decryptEnvelope(scope, other, rawNote.from, rawNote.e2ee, {
    msgId: rawNote.id,
    name: base.name,
    at: rawNote.at,
    isLive: liveMsgKeys.has(`${scope}:${rawNote.id}`),
    isEdit: Boolean(rawNote.edited),
  })
  return applyDecrypted(ctrl, origin, scope, { ...base, e2ee: rawNote.e2ee }, dec)
}

/** Decrypt a Place Encrypted Private Channel `Message` into a display-ready `Message` (blocks plaintext injection). */
export function decryptChannelMessageForUi(msg: Message): Message {
  if (!msg.e2ee) {
    if (!msg.event && isEncryptedChannel(msg.channel)) {
      return {
        ...msg,
        text: tr(
          'Message non chiffré bloqué dans ce salon chiffré.',
          'Unencrypted message blocked in this encrypted channel.',
        ),
        files: undefined,
      }
    }
    return msg
  }
  const ctrl = ensurePlaceController()
  const origin = net.base || ''
  const scope = channelScopeFor(msg.channel)
  if (!scope || !ctrl) return applyDecrypted(ctrl, origin, scope, msg, null)
  const dec = ctrl.decryptEnvelope(scope, msg.channel, msg.author, msg.e2ee, {
    msgId: msg.id,
    name: msg.name,
    at: msg.at,
    isLive: liveMsgKeys.has(`${scope}:${msg.id}`),
    isEdit: Boolean(msg.edited),
  })
  return applyDecrypted(ctrl, origin, scope, msg, dec)
}

/** What stands for a file until it is deciphered: a picture of nothing. */
export const DECRYPTING_URL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
/** Resolve an attachment URL: returns the decrypted `blob:` URL for E2EE attachments, else the standard server URL. */
export function resolveAttachmentUrl(fileId: string, fallbackUrl: (id: string) => string, scopeOrigin?: string): string {
  const origin = scopeOrigin ?? (fallbackUrl === home.file ? (home.front || addresses.front) : (net.base || ''))
  if (!origin) return fallbackUrl(fileId)
  const dKey = descriptorKey(origin, fileId)
  const entry = activeDescriptors.get(dKey)
  if (!entry) return fallbackUrl(fileId)
  const cached = entry.ctrl.cachedAttachmentUrl(entry.desc)
  if (cached) return cached
  if (!isAttachmentRetryCoolingDown(dKey)) {
    void entry.ctrl.decryptAttachmentUrl(entry.desc).then((u) => {
      if (!u) {
        failedAttachments.set(dKey, Date.now())
        scheduleAttachmentRetryPaint()
      } else {
        failedAttachments.delete(dKey)
        bumpUi()
      }
    }).catch(() => {
      failedAttachments.set(dKey, Date.now())
      scheduleAttachmentRetryPaint()
    })
  }
  // Transparent 1x1 placeholder while decrypting locally (never sends raw encrypted bytes to <img>/<video>)
  return DECRYPTING_URL
}

/** True for any user-to-user DM or group DM where opt-in post-quantum E2EE can be toggled. */
export function canEnableDmE2ee(target: string | null): boolean {
  if (!target || target === SUPPORT_BOT_ID) return false
  if (!isGroupId(target) && home.friends.get(target)?.official) return false
  return Boolean(home.connected && home.me)
}

/** True when opt-in post-quantum E2EE is enabled/pinned for this DM or group (pinned E2EE overrides server `official` flag). */
export function isEncryptedDmTarget(target: string | null): boolean {
  return Boolean(target && home.connected && home.me && home.isDmE2eeEnabled(target))
}

/** Enable or disable opt-in post-quantum E2EE for new messages in this DM or group (with signed proof). */
export function toggleDmE2ee(target: string, enabled: boolean): void {
  if (!canEnableDmE2ee(target)) return
  const ctrl = ensureHomeController()
  const scope = dmScopeFor(target)
  const proof = ctrl && scope ? ctrl.signDmToggle(scope, enabled) ?? undefined : undefined
  home.setDmE2ee(target, enabled, proof)
  bumpUi()
  if (enabled && ctrl && scope) {
    void ctrl.start().then(() => ctrl.ensureSession(scope, target, { requireE2ee: true })).catch(() => { /* retried on send */ })
  }
}

const encChPinKey = (origin: string): string =>
  `rooftop.encChPins:${origin.trim().toLowerCase().replace(/\/+$/, '')}`

function loadPinnedEncryptedChannels(origin: string): Set<string> {
  if (!origin || typeof localStorage === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(encChPinKey(origin))
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? new Set(parsed.filter((s): s is string => typeof s === 'string' && s.length > 0)) : new Set()
  } catch {
    return new Set()
  }
}

function pinEncryptedChannels(origin: string, channels: readonly { id: string; encrypted?: boolean }[]): void {
  if (!origin || typeof localStorage === 'undefined') return
  const encIds = channels.filter((c) => c.encrypted).map((c) => c.id)
  if (!encIds.length) return
  const pins = loadPinnedEncryptedChannels(origin)
  let added = false
  for (const id of encIds) {
    if (!pins.has(id)) {
      pins.add(id)
      added = true
    }
  }
  if (added) {
    try { localStorage.setItem(encChPinKey(origin), JSON.stringify([...pins].sort())) } catch { /* ignore */ }
  }
}

export function isEncryptedChannel(channelId: string | null | undefined): boolean {
  if (!channelId) return false
  const ch = net.channels.find((c) => c.id === channelId)
  if (ch?.encrypted) {
    if (net.base) pinEncryptedChannels(net.base, [ch])
    return true
  }
  return Boolean(net.base && loadPinnedEncryptedChannels(net.base).has(channelId))
}

/** Encrypts a text for a conversation; null when its session is not ready, or the account changed meanwhile. */
async function sealDmText(target: string, text: string, persona?: MessagePersona): Promise<EncryptedMessageEnvelope | null> {
  const boundMe = home.me
  const ctrl = ensureHomeController()
  const scope = dmScopeFor(target)
  if (!ctrl || !scope || !boundMe) return null
  const same = (): boolean => !loggedOut && home.me === boundMe && homeCtrl === ctrl
  beginHomeOp(ctrl)
  try {
    await ctrl.start()
    if (await ctrl.ensureSession(scope, target, { requireE2ee: true }) !== 'ready' || !same()) return null
    const env = await ctrl.encryptOutgoing(scope, target, text, [], { requireE2ee: true, persona })
    return same() ? env : null
  } finally {
    endHomeOp(ctrl)
  }
}

/** The same for an encrypted room, on the server on screen only: its keys are not here for the others. */
async function sealRoomText(base: string, channelId: string, text: string, persona?: MessagePersona): Promise<EncryptedMessageEnvelope | null> {
  const bound = ensurePlaceControllerWithNet()
  const scope = bound ? channelMlsScope(bound.origin, channelId) : ''
  if (!bound || !scope || bound.origin !== base) return null
  beginPlaceOp(bound.ctrl)
  try {
    return await bound.ctrl.encryptOutgoing(scope, channelId, text, [], { requireE2ee: true, persona })
  } finally {
    endPlaceOp(bound.ctrl)
  }
}

/** Send a DM / Group DM message: cloud-synced by default, strict fail-closed post-quantum X-Wing E2EE when opted in. */
export async function sendDmTextWithE2ee(
  target: string,
  text: string,
  reply?: number,
  persona?: MessagePersona,
  signal?: AbortSignal,
): Promise<boolean> {
  // During a cut too: kept in clear for later, the server would refuse it and it would wait for ever.
  if (!home.isDmE2eeEnabled(target)) {
    home.say(target, text, undefined, reply, persona)
    return true
  }
  const boundMe = home.me
  const ctrl = ensureHomeController()
  const scope = dmScopeFor(target)
  if (!ctrl || !scope || !boundMe) {
    showNoticeToast(
      tr('Envoi bloqué : session chiffrée indisponible, réessaie dans un instant.', 'Send blocked: encrypted session unavailable, retry shortly.'),
      'warn',
    )
    return false
  }
  beginHomeOp(ctrl)
  try {
    await ctrl.start()
    if (signal?.aborted) return false
    if (homeCtrl === ctrl) { homeStartFailed = false; homeStartExhausted = false; homeStartAttempts = 0 }
    // Opt-in encrypted DM: strictly fail-closed (never silently downgrade while encryption is enabled).
    const mode = await ctrl.ensureSession(scope, target, { requireE2ee: true })
    if (signal?.aborted || loggedOut || home.me !== boundMe || homeCtrl !== ctrl) return false
    if (mode !== 'ready') {
      showNoticeToast(
        tr('Session chiffrée indisponible, réessaie dans un instant.', 'Encrypted session unavailable, retry shortly.'),
        'warn',
      )
      return false
    }
    const env = await ctrl.encryptOutgoing(scope, target, text, [], { requireE2ee: true, persona })
    if (signal?.aborted || loggedOut || home.me !== boundMe || homeCtrl !== ctrl) return false
    if (!env) return false
    // Always pass empty plaintext text alongside `e2ee` so zero plaintext leaves this module.
    home.say(target, '', undefined, reply, undefined, { e2ee: env })
    return true
  } catch (err) {
    console.warn('[e2ee/dm] blocked unencrypted send on opted-in encrypted conversation:', err)
    showNoticeToast(
      tr('Envoi bloqué : session chiffrée indisponible, réessaie dans un instant.', 'Send blocked: encrypted session unavailable, retry shortly.'),
      'warn',
    )
    return false
  } finally {
    endHomeOp(ctrl)
  }
}

/** Send a message in a Place channel: enforces strict fail-closed X-Wing E2EE on encrypted private channels. */
export async function sendChannelTextWithE2ee(
  channelId: string,
  text: string,
  reply?: number,
  quiet?: boolean,
  persona?: MessagePersona,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!isEncryptedChannel(channelId)) {
    net.say(channelId, text, undefined, reply, quiet, persona)
    return true
  }
  const bound = ensurePlaceControllerWithNet()
  const scope = bound ? channelMlsScope(bound.origin, channelId) : ''
  if (!bound || !scope) {
    showNoticeToast(
      tr('Session chiffrée indisponible, réessaie dans un instant.', 'Encrypted session unavailable, retry shortly.'),
      'warn',
    )
    return false
  }
  beginPlaceOp(bound.ctrl)
  try {
    const env = await bound.ctrl.encryptOutgoing(scope, channelId, text, [], { requireE2ee: true, persona })
    if (signal?.aborted || !env) return false
    // Always pass empty plaintext text alongside `e2ee` so zero plaintext leaves this module.
    bound.boundNet.say(channelId, '', undefined, reply, quiet, undefined, { e2ee: env })
    return true
  } catch (err) {
    console.warn('[e2ee/channel] send blocked (fail-closed):', err)
    return false
  } finally {
    endPlaceOp(bound.ctrl)
  }
}

/** A file encrypted and on the server, with what opens it. */
export interface SealedFile { fileRef: FileRef; descriptor: E2eeAttachmentDescriptor }
/** Says which file a failure is about. */
const about = (index: number) => (error: unknown): never => { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { index }) }

/**
 * Encrypt & upload staged attachments client-side (AES-256-GCM + SHA-256) and send as one E2EE message.
 * Returns `'handled'` when sent encrypted, `'plaintext_allowed'` ONLY when neither an encrypted channel
 * nor an active DM E2EE session applies (and the server confirmed no peer E2EE devices exist),
 * or throws when encryption fails on a protected target (fail-closed).
 */
export async function sendStagedWithE2ee(params: {
  friend: string | null
  channel: string | null
  items: Array<Pick<StagedFile, 'file' | 'image' | 'video' | 'width' | 'height' | 'spoiler' | 'alt'>>
  text: string
  reply?: number
  quiet?: boolean
  persona?: MessagePersona
  signal?: AbortSignal
  onFileProgress: (index: number, pct: number) => void
  /** The name the message already has, and its files already up, by place: a second try sends neither twice. */
  nonce?: string
  up?: Map<number, SealedFile>
}): Promise<'handled' | 'plaintext_allowed'> {
  const { friend, channel, items, text, reply, quiet, persona, signal, onFileProgress, nonce, up } = params
  // Without the conversations' connection, whether this one is encrypted is not sure: nothing goes up until it is back.
  const from = home.owner
  for (const until = Date.now() + 30_000; friend && !home.connected;) {
    if (signal?.aborted || home.owner !== from || Date.now() > until) throw new Error('not connected')
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const useDm = Boolean(friend && isEncryptedDmTarget(friend))
  const useCh = Boolean(!friend && channel && isEncryptedChannel(channel))
  if (!useDm && !useCh) return 'plaintext_allowed'

  const boundHomeMe = useDm ? home.me : null
  const placeBound = useCh ? ensurePlaceControllerWithNet() : null
  const ctrl = useDm ? ensureHomeController() : (placeBound?.ctrl ?? null)
  const scope = useDm ? dmScopeFor(friend!) : (placeBound ? channelMlsScope(placeBound.origin, channel!) : '')
  const target = useDm ? friend! : channel!
  if (!ctrl || !scope || (useDm && !boundHomeMe)) {
    throw new Error('encrypted session unavailable')
  }

  if (useDm) beginHomeOp(ctrl)
  if (useCh && placeBound) beginPlaceOp(placeBound.ctrl)
  try {
    await ctrl.start()
    if (signal?.aborted) throw new Error('encrypted send timed out')
    if (useDm && homeCtrl === ctrl) { homeStartFailed = false; homeStartExhausted = false; homeStartAttempts = 0 }
    if (useCh && placeCtrl === ctrl) { placeStartFailed = false; placeStartExhausted = false; placeStartAttempts = 0 }

    // Verify the MLS session is ready BEFORE preparing or uploading any opaque blobs (strict fail-closed).
    const mode = await ctrl.ensureSession(scope, target, { requireE2ee: true })
    if (signal?.aborted) throw new Error('encrypted send timed out')
    if (mode !== 'ready') {
      throw new Error('encrypted session not ready')
    }

    // Prepare & validate every file locally BEFORE uploading any bytes so size/format errors never orphan blobs.
    const prepared: Array<{
      blob: Blob
      meta: { name: string; mime: string; width?: number; height?: number; spoiler?: boolean; alt?: string }
    }> = []
    const e2eeCap = Math.min(channel ? (net.info?.uploadMaxBytes ?? UPLOAD_MAX) : UPLOAD_MAX, UPLOAD_E2EE_MAX)
    for (const [index, item] of items.entries()) {
      let blob: Blob = item.file
      let width = item.width
      let height = item.height
      let mime = item.file.type || 'application/octet-stream'
      let name = item.file.name
      if (item.image) {
        if (width && height && item.file.size <= e2eeCap) {
          // Already prepared & EXIF-stripped by `file-outbox.ts:ready()`: avoid double compression.
          name = replaceFileExtensionForMime(name, mime)
        } else {
          // Re-encode & strip EXIF locally BEFORE client-side AES-256-GCM encryption!
          const picture = await prepare(item.file).catch((error: unknown) => about(index)(Object.assign(new Error(String(error)), { code: 'bad_picture' })))
          URL.revokeObjectURL(picture.url)
          if (picture.blob.size > e2eeCap) throw Object.assign(new Error('too large'), { status: 413, max: e2eeCap, index })
          blob = picture.blob
          width = picture.width
          height = picture.height
          mime = picture.blob.type || mime
          name = replaceFileExtensionForMime(name, mime)
        }
      } else {
        if (item.file.size > e2eeCap) throw Object.assign(new Error('too large'), { status: 413, max: e2eeCap, index })
        if (item.video && (!width || !height)) {
          const meta = await probeVideoMeta(item.file)
          if (meta.width && meta.height) { width = meta.width; height = meta.height }
        }
      }
      prepared.push({
        blob,
        meta: {
          name,
          mime,
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
          ...(item.spoiler ? { spoiler: true } : {}),
          ...(item.alt ? { alt: item.alt } : {}),
        },
      })
    }

    // Upload sequentially so a failure aborts immediately without wasting remaining uploads.
    const uploaded: SealedFile[] = []
    for (let idx = 0; idx < prepared.length; idx += 1) {
      const entry = prepared[idx]!
      if (signal?.aborted) throw new Error('encrypted send timed out')
      const one = up?.get(idx) ?? await ctrl.encryptAndUploadFile(entry.blob, entry.meta, (pct) => onFileProgress(idx, pct)).catch(about(idx))
      up?.set(idx, one)
      uploaded.push(one)
    }

    const fileIds = uploaded.map((u) => u.fileRef.id)
    const descriptors = uploaded.map((u) => u.descriptor)
    // Once opaque ciphertext blobs are uploaded, NEVER fall back to plaintext (throws cleanly so caller restores composer).
    const env = await ctrl.encryptOutgoing(scope, target, text, descriptors, { requireE2ee: true, persona })
    if (signal?.aborted) {
      throw new Error('encrypted send timed out')
    }
    if (!env) {
      throw new Error('encryption failed after encrypted upload')
    }
    if (useDm) {
      if (loggedOut || home.me !== boundHomeMe || homeCtrl !== ctrl) {
        throw new Error('account session changed during encrypted upload')
      }
      home.say(friend!, '', fileIds, reply, undefined, { e2ee: env, ...(nonce ? { nonce } : {}) })
    } else {
      placeBound!.boundNet.say(channel!, '', fileIds, reply, quiet, undefined, { e2ee: env, ...(nonce ? { nonce } : {}) })
    }
    return 'handled'
  } finally {
    if (useDm) endHomeOp(ctrl)
    if (useCh && placeBound) endPlaceOp(placeBound.ctrl)
  }
}

/**
 * Edit a DM or Encrypted Channel message, preserving E2EE anti-downgrade & encrypted attachment descriptors.
 * Returns `'plaintext_allowed'` ONLY for legacy plaintext messages, `'handled'` on success, or `'failed'` (fail-closed, never falls back to plaintext).
 */
export async function editMessageWithE2ee(
  friend: string | null,
  channelId: string | null,
  msgId: number,
  newText: string,
  wasEncrypted: boolean,
  signal?: AbortSignal,
): Promise<'handled' | 'failed' | 'plaintext_allowed'> {
  if (!wasEncrypted) return 'plaintext_allowed'
  const useDm = Boolean(friend)
  const boundHomeMe = useDm ? home.me : null
  const placeBound = useDm ? null : ensurePlaceControllerWithNet()
  const ctrl = useDm ? ensureHomeController() : (placeBound?.ctrl ?? null)
  const scope = useDm ? dmScopeFor(friend!) : (placeBound ? channelMlsScope(placeBound.origin, channelId ?? '') : '')
  const target = useDm ? friend! : (channelId ?? '')
  if (!ctrl || !scope || !target || (useDm && !boundHomeMe)) return 'failed'
  if (!decryptedMsgKeys.has(`${scope}:${msgId}`)) {
    showNoticeToast(
      tr('Impossible de modifier un message chiffré avant son déchiffrement.', 'Cannot edit an encrypted message before it is decrypted.'),
      'warn',
    )
    return 'failed'
  }
  if (useDm) beginHomeOp(ctrl)
  if (placeBound) beginPlaceOp(placeBound.ctrl)
  try {
    const prevAtts = lastAttachmentsByMsg.get(`${scope}:${msgId}`) ?? []
    const env = await ctrl.encryptOutgoing(scope, target, newText, prevAtts, { requireE2ee: true, editMsgId: msgId, persona: lastLookByMsg.get(`${scope}:${msgId}`) })
    if (signal?.aborted || !env) return 'failed'
    if (useDm) {
      if (loggedOut || home.me !== boundHomeMe || homeCtrl !== ctrl) return 'failed'
      home.edit(friend!, msgId, '', env)
    } else {
      placeBound!.boundNet.send({ t: 'edit', message: msgId, text: '', e2ee: env })
    }
    return 'handled'
  } catch {
    return 'failed'
  } finally {
    if (useDm) endHomeOp(ctrl)
    if (placeBound) endPlaceOp(placeBound.ctrl)
  }
}

/** Search locally decrypted E2EE messages (IndexedDB on-device index) and convert to `Message[]` for unified results. */
export function searchLocalE2ee(params: {
  dmTarget: string | null
  rawQuery: string
  sort: SearchSort
}): { messages: Message[]; words: string[] } {
  const ctrl = params.dmTarget ? homeCtrl : placeCtrl
  if (!ctrl) return { messages: [], words: [] }
  const { hits, words } = ctrl.searchIndex.search({
    ...(params.dmTarget ? { target: params.dmTarget } : {}),
    rawQuery: params.rawQuery,
    sort: params.sort,
    limit: 50,
  })
  const messages: Message[] = hits.map((h) => ({
    id: h.msgId,
    channel: h.target,
    author: h.author,
    name: h.name,
    text: h.text,
    at: h.at,
  }))
  return { messages, words }
}

/** Get live E2EE session info (Safety Code + active devices) for the current DM or Encrypted Channel. */
export function sessionInfoForDm(target: string): DmE2eeSessionInfo | null {
  if (!canEnableDmE2ee(target)) return null
  const scope = dmScopeFor(target)
  return scope && homeCtrl ? homeCtrl.getSessionInfo(scope) : null
}

export function sessionInfoForChannel(channelId: string): DmE2eeSessionInfo | null {
  if (!isEncryptedChannel(channelId)) return null
  const scope = channelScopeFor(channelId)
  return scope && placeCtrl ? placeCtrl.getSessionInfo(scope) : null
}

/** Opt-in Post-Quantum E2EE toggle, Safety Code & Key Transparency section for DM/Group Info panels. */
export function buildE2eeInfoSection(target: string): HTMLElement | null {
  if (!canEnableDmE2ee(target)) return null
  const enabled = home.isDmE2eeEnabled(target)
  const ctrl = ensureHomeController()
  const info = enabled ? sessionInfoForDm(target) : null
  const vaultSt = ctrl?.currentVaultState ?? 'initializing'
  const sec = make('div', 'dminfo-sec e2ee-sec')
  const head = make('div', 'dminfo-sechead')
  const titleWrap = make('span', `e2ee-head-lbl${enabled ? '' : ' is-off'}`)
  titleWrap.innerHTML = `${icon(enabled ? 'shield-check' : 'shield')}<span>${enabled ? tr('Chiffrement post-quantique', 'Post-quantum E2EE') : tr('Chiffrement de bout en bout', 'End-to-end encryption')}</span>`
  const badgeText = !enabled
    ? tr('Désactivé', 'Off')
    : info
      ? 'X-Wing'
      : vaultSt === 'locked'
        ? tr('Verrouillé', 'Locked')
        : tr('Synchronisation…', 'Syncing…')
  const badge = make('span', `e2ee-pill${enabled && info ? ' is-on' : !enabled ? ' is-off' : ''}`, badgeText)
  head.append(titleWrap, badge)
  sec.append(head)

  if (!enabled) {
    sec.append(make('p', 'e2ee-note', tr(
      'Messages synchronisés sur tous tes appareils (Web, Bureau, mobile). Active le chiffrement pour passer cette conversation en mode zéro-connaissance.',
      'Messages sync across all your devices (Web, Desktop, mobile). Enable encryption to switch this chat to zero-knowledge mode.',
    )))
    const enableBtn = make('button', 'b b-soft b-sm e2ee-toggle-btn') as HTMLButtonElement
    enableBtn.type = 'button'
    enableBtn.dataset.dmE2eeToggle = target
    enableBtn.innerHTML = `${icon('shield-check')}<span></span>`
    enableBtn.lastElementChild!.textContent = tr('Activer le chiffrement', 'Enable encryption')
    enableBtn.addEventListener('click', () => toggleDmE2ee(target, true))
    sec.append(enableBtn)
    return sec
  }

  if (vaultSt === 'locked') {
    const warn = make('p', 'e2ee-note warn', tr(
      'Coffre verrouillé sur cet appareil : déverrouille ta clé pour lire l’ancien historique.',
      'Vault locked on this device: unlock your key to read older history.',
    ))
    const openBtn = make('button', 'b b-main b-sm', tr('Déverrouiller le coffre', 'Unlock key vault')) as HTMLButtonElement
    openBtn.type = 'button'
    openBtn.addEventListener('click', () => { applySettingsSection('account'); setPrefs(true) })
    sec.append(warn, openBtn)
  }

  if (info) {
    const codeBox = make('button', 'e2ee-safety-code') as HTMLButtonElement
    codeBox.type = 'button'
    codeBox.title = tr('Cliquer pour copier le code de sécurité', 'Click to copy safety code')
    codeBox.append(
      make('small', '', tr('Code de sécurité (vérification de bout en bout)', 'Safety code (end-to-end verification)')),
      make('code', '', info.safetyCode),
    )
    codeBox.addEventListener('click', () => {
      void navigator.clipboard?.writeText(info.safetyCode).then(() => {
        showNoticeToast(tr('Code de sécurité copié', 'Safety code copied'), 'info')
      })
    })
    const meta = make(
      'small',
      'e2ee-meta',
      tr(
        `Époque ${info.epoch} · ${info.devices.length} appareil(s) actif(s) · OpenMLS ML-KEM-768 + X25519`,
        `Epoch ${info.epoch} · ${info.devices.length} active device(s) · OpenMLS ML-KEM-768 + X25519`,
      ),
    )
    sec.append(codeBox, meta)
    const peerIds = target.startsWith('g:')
      ? (home.groups.get(target)?.people.map((p) => p.id).filter((id) => id !== home.me) ?? [])
      : [target]
    const ktStatuses = peerIds
      .map((id) => ctrl?.getKtStatus(id) ?? null)
      .filter((s): s is NonNullable<typeof s> => s !== null)
    const anyMismatch = ktStatuses.find((s) => s.status === 'mismatch')
    const allVerified = peerIds.length > 0 && ktStatuses.length === peerIds.length && ktStatuses.every((s) => s.status === 'verified')
    if (anyMismatch) {
      const ktWarn = make(
        'p',
        'e2ee-note warn',
        tr(
          'Alerte Key Transparency : incohérence détectée sur le journal des clés.',
          'Key Transparency alert: cryptographic mismatch detected in key log.',
        ),
      )
      sec.append(ktWarn)
    } else if (allVerified) {
      const maxTree = Math.max(...ktStatuses.map((s) => s.treeSize))
      const ktEl = make(
        'small',
        'e2ee-meta e2ee-kt-ok',
        `${tr('Key Transparency vérifiée', 'Key Transparency verified')} · #${maxTree}`,
      )
      sec.append(ktEl)
    } else if (peerIds.length > 0) {
      const ktPending = make(
        'small',
        'e2ee-meta',
        tr('Vérification Key Transparency en cours…', 'Verifying Key Transparency…'),
      )
      sec.append(ktPending)
    }
  } else if (vaultSt !== 'locked') {
    sec.append(make('p', 'e2ee-note', tr(
      'Négociation des clés post-quantiques en cours…',
      'Negotiating post-quantum keys…',
    )))
  }

  const disableBtn = make('button', 'b b-quiet b-sm e2ee-toggle-btn is-off') as HTMLButtonElement
  disableBtn.type = 'button'
  disableBtn.dataset.dmE2eeToggle = target
  disableBtn.textContent = tr('Désactiver pour les nouveaux messages', 'Turn off for new messages')
  disableBtn.addEventListener('click', () => toggleDmE2ee(target, false))
  sec.append(disableBtn)
  return sec
}

/** Open compact Safety Code popover when clicking the E2EE badge in an Encrypted Private Channel header. */
export function openChannelE2eePopover(room: Channel, anchor: HTMLElement): void {
  const info = sessionInfoForChannel(room.id)
  menu.openFrom(anchor, (box) => {
    box.append(menu.section(tr('Salon privé chiffré (E2EE)', 'Encrypted private channel (E2EE)')))
    box.append(menu.note(
      info
        ? `${tr('Code de sécurité', 'Safety code')}: ${info.safetyCode} · ${info.devices.length} ${tr('appareils', 'devices')}`
        : tr('OpenMLS X-Wing (ML-KEM-768 + X25519) — aucun contenu de message ni fichier en clair sur le serveur.', 'OpenMLS X-Wing (ML-KEM-768 + X25519) — no message or file contents in plaintext on the server.'),
    ))
    if (info) {
      box.append(menu.item({
        icon: 'copy',
        label: tr('Copier le code de sécurité', 'Copy safety code'),
        run: () => {
          void navigator.clipboard?.writeText(info.safetyCode).then(() => {
            showNoticeToast(tr('Code de sécurité copié', 'Safety code copied'), 'info')
          })
        },
      }))
    }
  }, { tag: `che2ee:${room.id}`, anchor, ariaLabel: 'E2EE' })
}

/** Settings → Account card: zero-friction Passkey PRF vault link + 256-bit Offline Recovery Key backup & restore. */
let revealedRecovery = false
let confirmResetVault = false
export function e2eeVaultCard(again: () => void): HTMLElement {
  const ctrl = ensureHomeController()
  const box = make('div', 'sbox e2ee-vault-card')
  const head = make('div', 'dev-head sbox-head-row')
  const headLeft = make('div', 'dev-head-left')
  const ico = make('i', 'sbox-ico')
  ico.innerHTML = icon('shield')
  headLeft.append(ico, make('h4', '', tr('Coffre de clés E2EE (Post-quantique)', 'E2EE Key Vault (Post-quantum)')))
  const st = ctrl?.currentVaultState ?? 'initializing'
  const statusLbl = st === 'locked'
    ? tr('Verrouillé sur cet appareil', 'Locked on this device')
    : st === 'ready'
      ? tr('Actif · OpenMLS X-Wing (ML-KEM-768)', 'Active · OpenMLS X-Wing (ML-KEM-768)')
      : tr('Initialisation…', 'Initializing…')
  headLeft.append(make('span', `dev-count${st === 'locked' ? ' warn' : ''}`, statusLbl))
  head.append(headLeft)
  box.append(head)

  const desc = make('p', 'e2ee-vault-desc', tr(
    'Protège les appels vocaux et vidéo (chiffrés de bout en bout sur serveurs compatibles) ainsi que les messages privés et salons chiffrés activés à la demande. Le serveur ne peut jamais lire ces clés ni leur contenu.',
    'Protects voice and video calls (end-to-end encrypted on compatible servers) plus opt-in encrypted DMs and encrypted private channels. The server can never read these keys or contents.',
  ))
  box.append(desc)

  const rp = typeof location !== 'undefined' ? location.hostname : ''
  const prfAvail = canPasskey(rp)

  if (ctrl && st === 'locked') {
    const unlockWrap = make('div', 'e2ee-unlock-wrap')
    const lockedHint = make('p', 'e2ee-locked-note', tr(
      'Nouvel appareil : tu peux déjà envoyer et recevoir de nouveaux messages chiffrés. Déverrouille le coffre pour déchiffrer ton ancien historique.',
      'New device: you can already send and receive new encrypted messages. Unlock the vault to decrypt past history.',
    ))
    unlockWrap.append(lockedHint)
    if (prfAvail && ctrl.hasPrfPasskeyLinked) {
      const prfBtn = make('button', 'b b-main b-sm', tr('Déverrouiller en 1 clic (Passkey)', 'Unlock in 1 click (Passkey)')) as HTMLButtonElement
      prfBtn.type = 'button'
      prfBtn.addEventListener('click', () => {
        prfBtn.disabled = true
        void ctrl.unlockWithPasskeyPrf(rp).then((ok) => {
          if (ok) {
            confirmResetVault = false
            showNoticeToast(tr('Coffre déverrouillé ! Historique restauré.', 'Vault unlocked! History restored.'), 'info')
          } else {
            showNoticeToast(tr('Passkey PRF indisponible — utilise ta clé de récupération.', 'Passkey PRF unavailable — use your recovery key.'), 'warn')
          }
          again()
        }).catch(() => {
          showNoticeToast(tr('Déverrouillage annulé.', 'Unlock cancelled.'), 'warn')
          again()
        })
      })
      unlockWrap.append(prfBtn)
    }

    const form = make('form', 'e2ee-rec-form') as HTMLFormElement
    const inp = make('input', 'e2ee-rec-input') as HTMLInputElement
    inp.type = 'text'
    inp.placeholder = tr('Colle ta clé de récupération (11 blocs)…', 'Paste your recovery key (11 groups)…')
    inp.autocomplete = 'off'
    inp.spellcheck = false
    const goBtn = make('button', 'b b-soft b-sm', tr('Restaurer', 'Restore')) as HTMLButtonElement
    goBtn.type = 'submit'
    form.addEventListener('submit', (ev) => {
      ev.preventDefault()
      const val = inp.value.trim()
      if (!val) return
      goBtn.disabled = true
      void ctrl.unlockWithRecoveryKey(val).then((ok) => {
        if (ok) {
          confirmResetVault = false
          showNoticeToast(tr('Coffre déverrouillé ! Historique restauré.', 'Vault unlocked! History restored.'), 'info')
          again()
        } else {
          goBtn.disabled = false
          showNoticeToast(tr('Clé de récupération invalide.', 'Invalid recovery key.'), 'warn')
        }
      }).catch(() => {
        goBtn.disabled = false
        showNoticeToast(tr('Clé de récupération invalide ou corrompue (vérification échouée).', 'Invalid or corrupted recovery key (checksum failed).'), 'warn')
      })
    })
    form.append(inp, goBtn)
    unlockWrap.append(form)

    const resetBox = make('div', 'e2ee-reset-wrap')
    if (!confirmResetVault) {
      const resetAskRow = make('div', 'e2ee-reset-row')
      resetAskRow.append(make('span', 'e2ee-reset-hint', tr('Tu n’as plus ton ancienne clé de récupération ?', 'Lost your old recovery key?')))
      const askBtn = make('button', 'b b-soft b-sm e2ee-reset-btn') as HTMLButtonElement
      askBtn.type = 'button'
      askBtn.innerHTML = `${icon('refresh-cw')}<span></span>`
      askBtn.lastElementChild!.textContent = tr('Réinitialiser le coffre', 'Reset key vault')
      askBtn.addEventListener('click', () => {
        confirmResetVault = true
        again()
      })
      resetAskRow.append(askBtn)
      resetBox.append(resetAskRow)
    } else {
      resetBox.append(make('p', 'e2ee-reset-warn', tr(
        'Crée un nouveau coffre de sauvegarde pour cet appareil. L’ancien historique chiffré sur d’anciens appareils ne pourra plus être restauré.',
        'Creates a fresh backup vault for this device. Locked history from previous devices will no longer be recoverable.',
      )))
      const acts = make('div', 'e2ee-reset-acts')
      const cancelBtn = make('button', 'b b-soft b-sm', tr('Annuler', 'Cancel')) as HTMLButtonElement
      cancelBtn.type = 'button'
      cancelBtn.addEventListener('click', () => {
        confirmResetVault = false
        again()
      })
      const confirmBtn = make('button', 'b b-danger b-sm e2ee-reset-btn') as HTMLButtonElement
      confirmBtn.type = 'button'
      confirmBtn.innerHTML = `${icon('refresh-cw')}<span></span>`
      confirmBtn.lastElementChild!.textContent = tr('Confirmer la réinitialisation', 'Confirm reset')
      confirmBtn.addEventListener('click', () => {
        confirmBtn.disabled = true
        void ctrl.resetVault().then(() => {
          confirmResetVault = false
          revealedRecovery = true
          showNoticeToast(tr('Nouveau coffre E2EE créé : note ta nouvelle clé de récupération.', 'New E2EE vault created: save your new recovery key.'), 'info')
          again()
        }).catch(() => {
          confirmBtn.disabled = false
          showNoticeToast(tr('Impossible de réinitialiser le coffre E2EE.', 'Could not reset the E2EE vault.'), 'warn')
          again()
        })
      })
      acts.append(cancelBtn, confirmBtn)
      resetBox.append(acts)
    }
    unlockWrap.append(resetBox)
    box.append(unlockWrap)
    return box
  }

  if (ctrl && (ctrl.isVaultInitExhausted || homeStartFailed || homeStartExhausted)) {
    const retryBtn = make('button', 'b b-soft b-sm', tr('Réessayer la synchronisation', 'Retry sync')) as HTMLButtonElement
    retryBtn.type = 'button'
    retryBtn.addEventListener('click', () => {
      retryBtn.disabled = true
      void ctrl.start().then(() => {
        if (homeCtrl === ctrl) {
          homeStartFailed = false
          homeStartExhausted = false
          homeStartAttempts = 0
        }
        return ctrl.retryVaultSync()
      }).catch((err) => {
        console.warn('[e2ee/home] manual retry failed:', err)
        if (homeCtrl === ctrl) homeStartFailed = true
      }).finally(() => {
        again()
        bumpUi()
      })
    })
    box.append(retryBtn)
    return box
  }

  if (ctrl && st === 'ready') {
    const acts = make('div', 'e2ee-vault-acts')
    if (prfAvail) {
      const linkBtn = make(
        'button',
        `b ${ctrl.hasPrfPasskeyLinked ? 'b-soft' : 'b-main'} b-sm`,
        ctrl.hasPrfPasskeyLinked
          ? tr('Passkey biométrique liée ✓', 'Biometric Passkey linked ✓')
          : tr('Lier une Passkey (déverrouillage 1 clic)', 'Link Passkey (1-click unlock)'),
      ) as HTMLButtonElement
      linkBtn.type = 'button'
      linkBtn.addEventListener('click', () => {
        linkBtn.disabled = true
        void ctrl.linkPasskeyPrf(rp).then((ok) => {
          if (ok) showNoticeToast(tr('Passkey PRF liée au coffre E2EE.', 'PRF Passkey linked to E2EE vault.'), 'info')
          else showNoticeToast(tr('Ton navigateur/appareil ne supporte pas encore l’extension Passkey PRF — garde ta clé de récupération.', 'Your browser/device does not support WebAuthn PRF yet — keep your recovery key safe.'), 'warn')
          again()
        }).catch(() => {
          showNoticeToast(tr('Liaison Passkey annulée.', 'Passkey link cancelled.'), 'warn')
          again()
        })
      })
      acts.append(linkBtn)
    }

    const recBtn = make(
      'button',
      'b b-soft b-sm',
      revealedRecovery ? tr('Masquer la clé de récupération', 'Hide recovery key') : tr('Afficher la clé de récupération', 'Show recovery key'),
    ) as HTMLButtonElement
    recBtn.type = 'button'
    recBtn.addEventListener('click', () => {
      if (revealedRecovery) {
        revealedRecovery = false
        again()
        return
      }
      recBtn.disabled = true
      void ctrl.ensureRecoveryKey().then(() => {
        revealedRecovery = true
        again()
      }).catch(() => {
        recBtn.disabled = false
      })
    })
    acts.append(recBtn)
    box.append(acts)

    if (revealedRecovery && ctrl.currentRecoveryKey) {
      const keyBox = make('div', 'e2ee-key-box')
      keyBox.append(make('code', 'e2ee-key-code', ctrl.currentRecoveryKey))
      const copyBtn = make('button', 'b b-quiet b-sm', tr('Copier', 'Copy')) as HTMLButtonElement
      copyBtn.type = 'button'
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(ctrl.currentRecoveryKey ?? '').then(() => {
          showNoticeToast(tr('Clé de récupération copiée — conserve-la hors ligne.', 'Recovery key copied — store it offline.'), 'info')
        })
      })
      keyBox.append(copyBtn)
      box.append(keyBox)
    }
  }
  return box
}

/** Wipe all local E2EE keys, encrypted MLS state, decrypted attachment URLs, and on-device search indexes on logout. Returns true only when every wipe succeeded. */
export async function clearAllE2eeOnLogout(): Promise<boolean> {
  wipingForLogout = true
  loggedOut = true
  try {
    if (attachmentRetryTimer) { clearTimeout(attachmentRetryTimer); attachmentRetryTimer = null }
    if (homeRetryTimer) { clearTimeout(homeRetryTimer); homeRetryTimer = null }
    if (placeRetryTimer) { clearTimeout(placeRetryTimer); placeRetryTimer = null }
    revealedRecovery = false
    homeStartFailed = false
    homeStartExhausted = false
    homeStartAttempts = 0
    placeStartFailed = false
    placeStartExhausted = false
    placeStartAttempts = 0
    try {
      if (typeof localStorage !== 'undefined') {
        for (const k of Object.keys(localStorage)) {
          if (k.startsWith('rooftop.e2eeTargets:')) localStorage.removeItem(k)
        }
      }
    } catch { /* ignore */ }
    activeDescriptors.clear()
    failedAttachments.clear()
    lastAttachmentsByMsg.clear()
    lastLookByMsg.clear()
    decryptedMsgKeys.clear()
    placeCtrlUnsub?.()
    placeCtrlUnsub = null
    const retiredHomes = [...retiredHomeControllers]
    retiredHomeControllers.clear()
    const retiredPlaceEntries = [...retiredPlaceControllers.entries()]
    retiredPlaceControllers.clear()
    // Unsubscribe every retired Place controller's `boundNet.onE2ee` listener before wiping so
    // late server frames can never hit a disposed controller or leak subscriptions after logout.
    for (const [, cleanup] of retiredPlaceEntries) {
      try { cleanup() } catch { /* ignore */ }
    }
    const retiredPlaces = retiredPlaceEntries.map(([ctrl]) => ctrl)
    const h = homeCtrl
    const p = placeCtrl
    homeCtrl = null
    homeCtrlKey = ''
    placeCtrl = null
    placeCtrlKey = ''
    placeCtrlNet = null
    // `clearOnLogout()` synchronously bumps the logout fence, calls `dispose()`, awaits in-flight
    // writes, and deletes IndexedDB under the storage lock for every active and retired controller.
    const toWipe = [h, p, ...retiredHomes, ...retiredPlaces].filter(
      (c): c is DmE2eeController => c !== null,
    )
    const results = await Promise.allSettled(toWipe.map((c) => c.clearOnLogout()))
    let allOk = true
    for (const r of results) {
      if (r.status === 'rejected' || !r.value) {
        allOk = false
        console.warn('[e2ee] failed to wipe local E2EE state on logout:', r.status === 'rejected' ? r.reason : 'db delete blocked/failed')
      }
    }
    return allOk
  } finally {
    wipingForLogout = false
    // `loggedOut` intentionally stays `true` until a fresh authenticated `home.onWelcome` fires,
    // so stray paint() calls before reload can never recreate wiped controllers.
  }
}

void lang
void t
