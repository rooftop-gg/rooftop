/** The door: a name, then a server to create or to join, and invite links. */
import type { ServerInfo } from '../../../shared/protocol'
import { isValidSpaceSlug } from '../../../shared/spaces'
import { readInvitedCounts } from '../../../shared/invite-door'
import { baseKey } from '../spaces'
import { extractFriendHandleFromHref, isRooftopOwnedInviteHref, normalizeInviteHref } from './door-link'
import type { AccountAnswer } from '../../../shared/account-client'
import { forgetRecentEmail, loadRecentEmails, normalizeRecentEmail } from '../../../shared/recent-emails'
import { savePendingOtp } from '../../../shared/pending-otp'
import { emailFits, normalizeEmail } from '../../../shared/sign-in'
import { suggestEmailTypo } from '../../../shared/email-typo'
import { icon } from '../icons'
import { t, lang, locale } from '../words'
import { act, addresses, kept, make, net, norm, rooftop, voice } from './core'
import { shell } from './shell'
import {
  accountState, applySettingsSection, conversationsState, elsewhere, enter, findShared, friendNamed, goToRoom, hangUp, home, inboxState, inviteFunnel, type Invited, isStreamerMode, joiningState, joinRoom,
  leaveRoomVoice, discoverPanel, lootPanel, maskEmail, navigationState, noteAdminClaimAttempt, notesOpen, online, openDm, openElsewhere, otpSendError, paint, reportPublicTelemetry, roomPeopleState, rooms,
  searchState, setNotes, setPrefs, setTab, settingsControlsState, shared, showNoticeToast, signedInNow, thumb, tr, isStandaloneServer } from './index'

// ---- the door: a name, then a server to create or to join

export function field(placeholder: string, value: string, submit: (value: string) => void | Promise<void>, label: string, back?: () => void, secret = false): HTMLFormElement {
  const form = make('form')
  form.style.cssText = 'display:flex;flex-direction:column;gap:8px'
  const input = make('input')
  input.placeholder = placeholder
  input.value = value
  input.spellcheck = false
  input.autocomplete = 'off'
  if (secret) input.type = 'password'
  const submitButton = act(label, true, () => undefined)
  submitButton.type = 'submit'
  form.append(input, submitButton)
  if (back) form.append(act(t.back, false, back))
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    // A password is what was typed, spaces included.
    const typed = secret ? input.value : input.value.trim()
    if (typed) void submit(typed)
  })
  // On a touch screen a focused field opens the keyboard over the page: the person taps it.
  if (!thumb) setTimeout(() => input.focus(), 0)
  return form
}

/** The way in: the address, and a code mailed to it. No password to choose, keep or forget. */
export function credentials(again: () => void): HTMLFormElement {
  const form = make('form')
  form.style.cssText = 'display:flex;flex-direction:column;gap:8px'
  form.noValidate = true
  const email = make('input')
  email.id = 'door-email'
  email.type = 'email'
  email.placeholder = t.emailPlaceholder
  email.setAttribute('aria-label', t.emailLabel)
  email.value = isStreamerMode() ? '' : accountState.mailing
  email.spellcheck = false
  email.autocomplete = 'email'
  if (navigationState.note) {
    email.setAttribute('aria-invalid', 'true')
    email.setAttribute('aria-describedby', 'door-note')
  }
  const emailWrap = make('div', 'door-email-wrap')
  const rememberBox = make('input', 'door-remember-cb') as HTMLInputElement
  rememberBox.type = 'checkbox'
  rememberBox.checked = accountState.rememberEmail
  rememberBox.addEventListener('change', () => {
    accountState.rememberEmail = rememberBox.checked
  })
  const changeAddress = (value: string): void => {
    const next = value.trim()
    if (next !== accountState.mailing) {
      accountState.rememberEmail = false
      rememberBox.checked = false
    }
    accountState.mailing = next
    accountState.mailingFromMaskedChip = false
  }
  const clearBtn = make('button', 'door-email-clear', '×')
  clearBtn.type = 'button'
  clearBtn.setAttribute('aria-label', t.doorClearEmail)
  clearBtn.title = t.doorUseAnotherEmail
  clearBtn.hidden = !email.value.trim()

  const typoBox = make('div', 'door-typo')
  typoBox.hidden = true
  let suggestedEmail: string | null = null

  const recentChips: Array<{ value: string; chip: HTMLButtonElement }> = []
  const syncTypoUi = (): void => {
    suggestedEmail = isStreamerMode() ? null : suggestEmailTypo(email.value)
    if (!suggestedEmail) {
      typoBox.hidden = true
      typoBox.replaceChildren()
      return
    }
    const target = suggestedEmail
    const fixBtn = make('button', 'door-typo-btn', target)
    fixBtn.type = 'button'
    fixBtn.addEventListener('click', () => {
      email.value = target
      changeAddress(target)
      if (navigationState.note) {
        navigationState.note = ''
        again()
        return
      }
      syncEmailUi()
      code.focus()
    })
    typoBox.replaceChildren(
      make('span', '', `${t.doorTypoAsk} `),
      fixBtn,
      make('span', '', ' ?'),
    )
    typoBox.hidden = false
  }
  const syncEmailUi = (): void => {
    const cur = email.value.trim().toLowerCase()
    clearBtn.hidden = !cur
    for (const item of recentChips) {
      const active = item.value === cur
      item.chip.classList.toggle('on', active)
      item.chip.setAttribute('aria-pressed', String(active))
    }
    syncTypoUi()
  }
  clearBtn.addEventListener('click', () => {
    email.value = ''
    changeAddress('')
    if (navigationState.note) {
      navigationState.note = ''
      again()
      return
    }
    syncEmailUi()
    email.focus()
  })
  email.addEventListener('input', () => {
    // Kept as it is typed: the form is built again when the server answers, or when the window changes size.
    changeAddress(email.value)
    syncEmailUi()
  })
  emailWrap.append(email, clearBtn)

  const code = act(t.sendCode, true, () => undefined)
  code.type = 'submit'
  // Pressing it leaves the keyboard open: closing it moves the page, and the finger would come up beside the button.
  code.addEventListener('mousedown', (event) => event.preventDefault())
  const sendCodeTo = (to: string, fromMaskedChip: boolean): void => {
    if (code.disabled) return
    code.disabled = true
    void rooftop.account.askCode(to, locale)
      .catch((): AccountAnswer => ({ error: 'down' }))
      .then((sent) => {
        code.disabled = false
        if (sent.error) {
          if (sent.retryAfter && sent.retryAfter > 0) {
            accountState.otpCooldownUntil = Date.now() + sent.retryAfter * 1000
          }
          navigationState.note = otpSendError(sent.error, sent.retryAfter)
          again()
          return
        }
        if (fromMaskedChip) changeAddress(to)
        else accountState.mailing = to
        accountState.mailingFromMaskedChip = fromMaskedChip
        const cd = sent.cooldownSec ?? 30
        accountState.otpSentAt = Date.now()
        accountState.otpCooldownUntil = accountState.otpSentAt + cd * 1000
        savePendingOtp(
          typeof sessionStorage !== 'undefined' ? sessionStorage : null,
          { email: to, sentAt: accountState.otpSentAt, cooldownUntil: accountState.otpCooldownUntil },
          isStreamerMode(),
        )
        navigationState.note = ''
        navigationState.door = 'code'
        paint()
      })
  }

  const recent = loadRecentEmails(typeof localStorage !== 'undefined' ? localStorage : null)
  if (recent.length > 0) {
    const recentBox = make('div', 'door-recent')
    recentBox.append(make('span', 'door-recent-label', t.doorRecentTitle))
    const list = make('div', 'door-recent-list')
    const masked = isStreamerMode()
    for (const saved of recent) {
      const row = make('div', 'door-recent-row')
      const chip = make('button', 'door-recent-chip', masked ? maskEmail(saved) : saved)
      chip.type = 'button'
      chip.title = masked ? maskEmail(saved) : saved
      chip.addEventListener('click', () => {
        if (masked) {
          // Never expose plaintext email in the visible field while Streamer Mode is active.
          sendCodeTo(saved, true)
          return
        }
        email.value = saved
        changeAddress(saved)
        if (navigationState.note) {
          navigationState.note = ''
          again()
          return
        }
        syncEmailUi()
        code.focus()
      })
      const forget = make('button', 'door-recent-forget', '×')
      forget.type = 'button'
      forget.setAttribute('aria-label', t.doorRemoveEmail)
      forget.title = t.doorRemoveEmail
      forget.addEventListener('click', () => {
        forgetRecentEmail(typeof localStorage !== 'undefined' ? localStorage : null, saved)
        const nextVal = normalizeRecentEmail(email.value) === saved ? '' : email.value.trim()
        changeAddress(nextVal)
        again()
      })
      recentChips.push({ value: saved, chip })
      row.append(chip, forget)
      list.append(row)
    }
    recentBox.append(list)
    form.append(recentBox)
  }

  const rememberWrap = make('label', 'door-remember')
  rememberWrap.append(rememberBox, make('span', '', t.doorRememberEmail))

  const address = (): string | null => {
    const clean = normalizeEmail(email.value)
    accountState.mailing = clean
    accountState.mailingFromMaskedChip = false
    if (emailFits(clean)) {
      if (email.value !== clean) email.value = clean
      return clean
    }
    navigationState.note = t.badEmail
    again()
    return null
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const to = address()
    if (!to) return
    sendCodeTo(to, false)
  })
  code.dataset.act = 'code'
  syncEmailUi()
  form.append(emailWrap, typoBox, rememberWrap, code)
  if (!thumb) setTimeout(() => email.focus(), 0)
  return form
}

/** Email + password login or registration form (when enabled by the server's auth policy). */
export function passwordCredentials(again: () => void): HTMLFormElement {
  const isSignup = accountState.passwordMode === 'signup'
  const form = make('form', 'door-pw-form')
  form.style.cssText = 'display:flex;flex-direction:column;gap:8px'
  form.noValidate = true

  const email = make('input') as HTMLInputElement
  email.id = 'door-email'
  email.type = 'email'
  email.placeholder = t.emailPlaceholder
  email.setAttribute('aria-label', t.emailLabel)
  email.value = isStreamerMode() ? '' : accountState.mailing
  email.spellcheck = false
  email.autocomplete = 'email'
  email.addEventListener('input', () => {
    accountState.mailing = email.value.trim()
  })
  const emailWrap = make('div', 'door-email-wrap')
  emailWrap.append(email)

  const pwWrap = make('div', 'door-pw-wrap')
  const pw = make('input') as HTMLInputElement
  pw.id = 'door-password'
  pw.type = 'password'
  pw.placeholder = t.doorPasswordPlaceholder
  pw.setAttribute('aria-label', t.doorPasswordPlaceholder)
  pw.autocomplete = isSignup ? 'new-password' : 'current-password'
  pw.spellcheck = false
  pw.maxLength = 128

  const eye = make('button', 'door-pw-eye') as HTMLButtonElement
  eye.type = 'button'
  eye.setAttribute('aria-label', t.doorPasswordShow)
  eye.innerHTML = icon('eye')
  let shown = false
  eye.addEventListener('click', () => {
    shown = !shown
    pw.type = shown ? 'text' : 'password'
    if (confirmPw) confirmPw.type = shown ? 'text' : 'password'
    eye.setAttribute('aria-label', shown ? t.doorPasswordHide : t.doorPasswordShow)
    eye.innerHTML = icon(shown ? 'eye-off' : 'eye')
  })
  pwWrap.append(pw, eye)

  let confirmPw: HTMLInputElement | null = null
  if (isSignup) {
    confirmPw = make('input') as HTMLInputElement
    confirmPw.id = 'door-password-confirm'
    confirmPw.type = 'password'
    confirmPw.placeholder = t.doorPasswordConfirmPlaceholder
    confirmPw.setAttribute('aria-label', t.doorPasswordConfirmPlaceholder)
    confirmPw.autocomplete = 'new-password'
    confirmPw.spellcheck = false
    confirmPw.maxLength = 128
  }

  const submitBtn = act(isSignup ? t.doorPasswordSignUp : t.doorPasswordSignIn, true, () => undefined)
  submitBtn.type = 'submit'
  submitBtn.dataset.act = 'password-submit'

  const switchBtn = make('button', 'door-link-btn', isSignup ? t.doorPasswordToSignIn : t.doorPasswordToSignUp) as HTMLButtonElement
  switchBtn.type = 'button'
  switchBtn.dataset.act = 'toggle-pw-mode'
  switchBtn.addEventListener('click', () => {
    accountState.passwordMode = isSignup ? 'signin' : 'signup'
    navigationState.note = ''
    again()
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (submitBtn.disabled) return
    const to = email.value.trim()
    accountState.mailing = to
    if (!/^\S+@\S+\.\S+$/.test(to)) {
      navigationState.note = t.badEmail
      again()
      return
    }
    const secret = pw.value
    if (isSignup) {
      if (!secret.trim() || secret.length < 8) {
        navigationState.note = t.doorPasswordWeak
        again()
        return
      }
      if (confirmPw && secret !== confirmPw.value) {
        navigationState.note = t.doorPasswordMismatch
        again()
        return
      }
    } else if (!secret) {
      navigationState.note = t.doorPasswordWrong
      again()
      return
    }
    submitBtn.disabled = true
    const req = isSignup
      ? rooftop.account.signUpPassword(to, secret, locale)
      : rooftop.account.signInPassword(to, secret, locale)
    void req
      .catch((): AccountAnswer => ({ error: 'down' }))
      .then((res) => {
        submitBtn.disabled = false
        if (res.error === 'exists') accountState.passwordMode = 'signin'
        signedInNow(res, t.doorPasswordWrong)
      })
  })

  form.append(emailWrap, pwWrap)
  if (confirmPw) form.append(confirmPw)
  form.append(submitBtn, switchBtn)
  if (!thumb) setTimeout(() => (toFocus(email, pw)).focus(), 0)
  return form
}

function toFocus(email: HTMLInputElement, pw: HTMLInputElement): HTMLInputElement {
  return email.value.trim() ? pw : email
}

/** The key a link carries after its address: rooftop.gg/i/<server>#<key>, or « #i=<key> » in an older link. */
function keyOf(hash: string): string | undefined {
  const rest = hash.replace(/^#/, '')
  if (!rest) return undefined
  if (!rest.includes('=')) { try { return decodeURIComponent(rest) } catch { return rest } }
  return new URLSearchParams(rest).get('i') ?? undefined
}
/** This tab's address for the app: keeps the invite key, current room, and private room key so desktop lands seamlessly. */
export const forApp = (): string => {
  const key = keyOf(location.hash)
  const room = rooms().find((r) => r.id === (voice.channel ?? searchState.readRoom))
  const params = new URLSearchParams()
  if (key) params.set('i', key)
  if (room) {
    params.set('r', room.id)
    if (room.inviteCode) params.set('rk', room.inviteCode)
  } else {
    const existing = new URLSearchParams(location.hash.replace(/^#/, ''))
    const r = existing.get('r')
    const rk = existing.get('rk')
    if (r) params.set('r', r)
    if (rk) params.set('rk', rk)
  }
  const curHash = new URLSearchParams(location.hash.replace(/^#/, ''))
  const existingOwner = curHash.get('owner') ?? curHash.get('admin')
  if (existingOwner && !params.has('owner')) params.set('owner', existingOwner)
  const hash = params.toString() ? `#${params.toString()}` : location.hash
  const appHost = isStandaloneServer() ? location.host : new URL(addresses.site).host
  const appPath = isStandaloneServer() && location.pathname === '/' ? '/' : location.pathname
  return `rooftop://${appHost}${appPath}${hash}`
}
/** Hand off an active browser call to the native desktop app so the user never appears twice in the room. */
export function openInDesktopApp(url = forApp()): void {
  const activeRoom = voice.channel
  if (voice.call) hangUp()
  else if (activeRoom) leaveRoomVoice()
  if (activeRoom) {
    showNoticeToast(
      tr('Ton appel continue dans l’application Rooftop.', 'Your call continues in the Rooftop app.'),
      'info',
      { label: t.callTakeBack, run: () => { void joinRoom(activeRoom) } },
    )
  }
  location.href = url
}
/** The server a pasted link leads to, and the key it carries. */
export function readLink(typed: string): { base: string; invite?: string } | null {
  try {
    const clean = normalizeInviteHref(typed)
    if (!clean) return null
    const url = new URL(clean.replace(/^rooftop:/i, 'https:'))
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const invite = keyOf(url.hash)
    // rooftop.gg/i/<server>: the one link, and the server is at its own address. An older link is that address.
    const rawName = /^\/i\/([^/]+)\/?$/i.exec(url.pathname)?.[1]?.toLowerCase()
    const name = rawName && isValidSpaceSlug(rawName) ? rawName : undefined
    const front = new URL(addresses.front)
    const base = name ? `${front.protocol}//${name}.${front.host.replace(/^new\./, '')}` : url.origin
    return { base, ...(invite ? { invite } : {}) }
  } catch { return null }
}
/** The pseudo a friend's link adds: rooftop.gg/i/@<pseudo> or rooftop.gg/u/<pseudo>. */
export function friendOfLink(typed: string): string {
  return extractFriendHandleFromHref(typed, addresses.site, addresses.front)
}
/** A tab that answered its link stops showing it: a reload goes to the app, the key off the address. */
export function leaveLinkAddress(): void {
  if (rooftop.platform === 'web' && (location.pathname.startsWith('/i/') || location.pathname.startsWith('/u/') || location.pathname.replace(/\/$/, '') === '/join' || /(?:^|[#&])(?:owner|admin)=/.test(location.hash))) history.replaceState(null, '', document.baseURI)
}

/** What a link leads to, from the server itself; nothing when it is not a place people talk in. */
export async function readServer(typed: string): Promise<Invited | null> {
  const link = readLink(typed)
  const answer = link && await fetch(`${link.base}/api/info`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : null) as Promise<(Partial<ServerInfo> & { app?: string; places?: string }) | null>).catch(() => null)
  // A front desk answers « rooftop » too, but nobody talks there.
  if (!link || answer?.app !== 'rooftop' || answer.places) return null
  const icon = typeof answer.icon === 'string' ? answer.icon.trim() : ''
  return {
    ...link,
    name: typeof answer.name === 'string' && answer.name.trim() ? answer.name : link.base,
    ...readInvitedCounts(answer),
    ...(typeof answer.about === 'string' && answer.about ? { about: answer.about } : {}),
    ...(icon ? { icon } : {}),
  }
}

/**
 * Resolve a friend profile link once signed in and Home WS has synced friends/asks/asked.
 * External links (`directFromCard !== true`) NEVER auto-accept an incoming friend request or
 * auto-send a friend request without explicit confirmation via the `befriend` door screen.
 */
export function resolvePendingFriendLink(
  friend: string,
  opts?: { directFromCard?: boolean; answered?: boolean },
): void {
  const clean = friend.trim()
  if (!clean) return
  if (norm(clean) === norm(kept.get('rooftop.name'))) {
    navigationState.befriend = ''
    leaveLinkAddress()
    if (accountState.inside) {
      applySettingsSection('profile')
      setPrefs(true)
    }
    return
  }
  const existing = friendNamed(clean)
  if (existing) {
    navigationState.befriend = ''
    navigationState.note = ''
    leaveLinkAddress()
    if (settingsControlsState.prefs) setPrefs(false)
    if (notesOpen) setNotes(false)
    shell.closeHome()
    openDm(existing.id)
    paint()
    return
  }
  const incoming = friendNamed(clean, home.asks)
  if (incoming) {
    if (opts?.directFromCard || opts?.answered) {
      navigationState.befriend = ''
      leaveLinkAddress()
      home.accept(incoming.id)
      showNoticeToast(`${tr('Demande acceptée :', 'Request accepted:')} @${incoming.name}`, 'info')
      paint()
      return
    }
    navigationState.befriend = incoming.name
    navigationState.note = ''
    if (settingsControlsState.prefs) setPrefs(false)
    if (notesOpen) setNotes(false)
    shell.closeHome()
    navigationState.door = 'befriend'
    paint()
    return
  }
  if (friendNamed(clean, home.asked)) {
    navigationState.befriend = ''
    leaveLinkAddress()
    showNoticeToast(`${tr('Demande déjà envoyée à', 'Request already sent to')} @${clean}`, 'info')
    paint()
    return
  }
  if (opts?.directFromCard || opts?.answered) {
    navigationState.befriend = ''
    leaveLinkAddress()
    home.add(clean)
    setTab('friends')
    paint()
    return
  }
  navigationState.befriend = clean
  navigationState.note = ''
  if (settingsControlsState.prefs) setPrefs(false)
  if (notesOpen) setNotes(false)
  shell.closeHome()
  navigationState.door = 'befriend'
  paint()
}

/** A link from outside, or pressed in the text. Entering opens a mic: that stays the person's to press, whoever made the link. */
export async function askJoin(address: string): Promise<void> {
  const cleanAddress = normalizeInviteHref(address)
  if (!cleanAddress) return
  const friend = friendOfLink(cleanAddress)
  if (friend) {
    if (norm(friend) === norm(kept.get('rooftop.name'))) {
      leaveLinkAddress()
      if (accountState.inside) {
        applySettingsSection('profile')
        setPrefs(true)
      }
      return
    }
    if (inviteFunnel.recordOpened(cleanAddress, 'friend')) reportPublicTelemetry('ux_invite_funnel', 'opened')
    accountState.linkGiven = cleanAddress
    if (!accountState.inside || !home.live) {
      // Hold until sign-in & Home WS Welcome populate friends/asks/asked (`home.onWelcome` replays it).
      navigationState.befriend = friend
      return
    }
    resolvePendingFriendLink(friend)
    return
  }
  const server = await readServer(cleanAddress)
  if (!server) {
    if (accountState.inside && isRooftopOwnedInviteHref(cleanAddress, addresses.site, addresses.front)) {
      showNoticeToast(tr("Lien d'invitation invalide ou serveur introuvable.", 'Invalid invite link or server not found.'), 'warn')
    }
    return
  }
  if (inviteFunnel.recordOpened(cleanAddress, 'server', baseKey(server.base))) reportPublicTelemetry('ux_invite_funnel', 'opened')
  if (!shared) await findShared()
  // Another server than the one place: its own page, outside the app. A tab opened by that link becomes that page.
  if (elsewhere(server.base)) {
    leaveLinkAddress()
    if (accountState.inside || rooftop.platform !== 'web') openElsewhere(server.base, server.invite)
    else location.replace(`${server.base}/join?lang=${lang}${server.invite ? `#i=${encodeURIComponent(server.invite)}` : ''}`)
    return
  }
  const hashParams = (() => { try { return new URLSearchParams(new URL(cleanAddress.replace(/^rooftop:/i, 'https:')).hash.slice(1)) } catch { return new URLSearchParams() } })()
  const room = hashParams.get('r') ?? ''
  const roomKey = hashParams.get('rk') ?? ''
  const adminKey = (hashParams.get('owner') ?? hashParams.get('admin'))?.trim() ?? ''
  if (adminKey) noteAdminClaimAttempt()
  if (accountState.inside) {
    if (settingsControlsState.prefs) setPrefs(false)
    if (notesOpen) setNotes(false)
    discoverPanel.close()
    lootPanel.close()
    shell.closeHome()
    conversationsState.dmWith = null
    if (inboxState.tab !== 'community') setTab('community')
    if (adminKey) leaveLinkAddress()
    if (room) {
      roomPeopleState.browseHall = false
      goToRoom(server.base, room, { fromInvite: true, ...(server.invite ? { invite: server.invite } : {}), ...(roomKey ? { roomKey } : {}) })
    } else if (adminKey || !online() || baseKey(net.base) !== baseKey(server.base)) {
      enter(server.base, { ...(server.invite ? { invite: server.invite } : {}), ...(adminKey ? { admin: adminKey } : {}), rejoin: true })
    } else {
      navigationState.door = null
      roomPeopleState.browseHall = true
      if (!voice.channel) searchState.readRoom = null
      paint()
    }
    return
  }
  navigationState.asked = {
    ...server,
    ...(adminKey ? { admin: adminKey } : {}),
  }
  accountState.linkGiven = cleanAddress
  if (room) { joiningState.goingTo = room; joiningState.goingToMessage = 0; joiningState.pendingRoomKey = roomKey; joiningState.joinedFromInvite = true; joiningState.wantReadOnly = true }
}
