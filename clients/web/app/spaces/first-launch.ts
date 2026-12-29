/** The first launch: silent non-blocking onboarding on Home, and the voice room in one click. */
import { baseKey } from '../../spaces'
import { spaceSlug, shouldShowFirstLaunchChoice, hasNonHubSpace, quickVoiceRoomName, spaceBase } from '../../../../shared/spaces'
import { NAME_MAX } from '../../../../shared/protocol'
import { lang } from '../../words'
import { win } from '../../scene'
import { addresses, kept, net } from '../core'
import {
  accountState, home, isE2eMode, isStandaloneServer, joinFirstVoiceAndCopyLink, joiningState, markOnboarded, navigationState, type OnboardingChoiceAction, online,
  openSpace, reportError, reportTelemetry, shared, showNoticeToast, tr, trackZenhook,
  WEB_ONBOARD_CHOICE_DONE_KEY, WEB_ONBOARDED_KEY,
} from '../index'
import { createPlace, createPlaceErrorText } from './create-place'
import { classifyCreatePlaceError } from './create-space-error'

export function trackOnboardingChoice(action: OnboardingChoiceAction): void {
  reportTelemetry('ux_onboarding_choice', action)
  trackZenhook('onboarding_choice', { action })
}

export function maybeOpenFirstLaunchChoice(): boolean {
  if (!accountState.inside || win.classList.contains('login') || isStandaloneServer()) return false
  if (navigationState.firstLaunchChecked) return false
  navigationState.firstLaunchChecked = true
  const hubSlug = shared ? spaceSlug(addresses.front, shared) : ''
  const show = shouldShowFirstLaunchChoice({
    isMobileShell: false,
    isE2e: isE2eMode(),
    fromDeepLink: navigationState.firstLaunchFromLink || Boolean(accountState.pendingRouteDm),
    onboardedAtServer: Boolean(home.onboardedAt),
    alreadySeenLocally: kept.get(WEB_ONBOARD_CHOICE_DONE_KEY) === '1' || kept.get(WEB_ONBOARDED_KEY) === '1',
    justSignedUp: navigationState.firstLaunchJustSignedUp,
    hasNonHubSpace: hasNonHubSpace(home.spaces, hubSlug),
    hasFriends: home.friends.size > 0,
  })
  navigationState.firstLaunchJustSignedUp = false
  if (!isE2eMode() && !home.onboardedAt) {
    kept.set(WEB_ONBOARD_CHOICE_DONE_KEY, '1')
    markOnboarded()
  }
  return show
}

let quickVoiceInFlight = false

/**
 * Single-gesture first-session voice launcher: opens an existing owned private space (if called outside
 * onboarding) or creates a private room in 1 click, joins its voice channel, and copies the direct Web invite link.
 */
export async function launchQuickVoiceRoom(opts?: { fromOnboarding?: boolean; onDone?: () => void; onError?: (msg: string) => void }): Promise<void> {
  if (quickVoiceInFlight || !accountState.inside) return
  trackOnboardingChoice('quick_voice')
  const hubSlug = shared ? spaceSlug(addresses.front, shared) : ''
  const owned = !opts?.fromOnboarding
    ? home.spaces.find((s) => s.owner && s.slug && s.slug !== hubSlug)
    : undefined
  if (owned) {
    const ownedUrl = spaceBase(addresses.front, owned.slug)
    if (ownedUrl) {
      opts?.onDone?.()
      if (online() && baseKey(net.base) === baseKey(ownedUrl)) {
        await joinFirstVoiceAndCopyLink()
      } else {
        joiningState.pendingFirstVoiceAndCopy = true
        openSpace(ownedUrl)
      }
      return
    }
  }
  quickVoiceInFlight = true
  const roomName = quickVoiceRoomName(kept.get('rooftop.name') || accountState.account.name || '', lang === 'fr', NAME_MAX)
  try {
    const address = await createPlace(roomName, 'private')
    if (!accountState.inside) return
    opts?.onDone?.()
    joiningState.pendingFirstVoiceAndCopy = true
    openSpace(address)
  } catch (err) {
    const classified = classifyCreatePlaceError(err)
    const msg = classified.kind === 'limit' || classified.kind === 'slow' || classified.kind === 'account'
      ? createPlaceErrorText(classified)
      : tr("Impossible de lancer le salon vocal pour l'instant.", 'Could not start the voice room right now.')
    trackOnboardingChoice('error')
    if (classified.reportCode) reportError('onboarding_create', classified.reportCode)
    if (opts?.onError) opts.onError(msg)
    else if (accountState.inside) showNoticeToast(msg, 'warn')
  } finally {
    quickVoiceInFlight = false
  }
}
