/** Adding a server: a voice room in one click, a new server, an invitation or self-hosted address, and a shortcut to `/list`. */
import { NAME_MAX } from '../../../../shared/protocol'
import { parseSelfHostUrl } from '../../../../shared/spaces'
import { isRooftopOwnedInviteHref, normalizeInviteHref } from '../door-link'
import { icon } from '../../icons'
import { lang } from '../../words'
import { baseKey } from '../../spaces'
import { addresses, kept, make, rooftop } from '../core'
import { shell } from '../shell'
import {
  accountState, askJoin, discoverPanel, elsewhere, findShared, iconButton, isStandaloneServer, launchQuickVoiceRoom, lootPanel, markOnboarded, navigationState, type OnboardingChoiceAction, openElsewhere,
  openSpace, paint, readServer, reportError, shared, showNoticeToast, tr, trackOnboardingChoice, WEB_ONBOARD_CHOICE_DONE_KEY,
} from '../index'
import { createPlace, createPlaceErrorText, within } from './create-place'
import { classifyCreatePlaceError, fetchWithTimeout } from './create-space-error'

const badInvite = (): string => tr("Lien d'invitation invalide (ex. rooftop.gg/i/mon-serveur).", 'Invalid invite link (e.g. rooftop.gg/i/my-server).')

/** `first`: the first launch. It is skipped rather than closed, once and for all. */
export function openAddSpaceModal({ first = false }: { first?: boolean } = {}): void {
  navigationState.closeFirstLaunchChoiceModal?.()
  document.getElementById('addspacemodal')?.remove()
  let isPrivate = true, busy = false, closed = false, completed = false

  const backdrop = make('div', `asm-back${first ? ' first' : ''}`)
  backdrop.id = 'addspacemodal'
  const close = (): void => {
    if (closed) return
    closed = true
    if (navigationState.closeFirstLaunchChoiceModal === close) navigationState.closeFirstLaunchChoiceModal = null
    document.removeEventListener('keydown', onKey)
    backdrop.remove()
  }
  if (first) navigationState.closeFirstLaunchChoiceModal = close
  /** What was done, counted once at the first launch, which then never comes back. */
  const done = (action: OnboardingChoiceAction): void => {
    if (first && !completed) {
      completed = true
      navigationState.firstLaunchJustSignedUp = false
      kept.set(WEB_ONBOARD_CHOICE_DONE_KEY, '1')
      markOnboarded()
      trackOnboardingChoice(action)
    } else if (!first && action !== 'skipped') trackOnboardingChoice(action)
  }
  const leave = (action: OnboardingChoiceAction): void => { done(action); close() }
  const dismiss = (): void => leave('skipped')
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') { ev.preventDefault(); dismiss() }
  }
  backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop && !first) dismiss() })

  const title = first ? tr('Bienvenue sur Rooftop', 'Welcome to Rooftop') : tr('Ajouter un serveur', 'Add a server')
  const card = make('div', 'asm-card')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-label', title)
  const head = make('div', 'asm-head')
  const out = make('button', first ? 'asm-skip' : 'b b-quiet b-icon asm-close') as HTMLButtonElement
  out.type = 'button'
  if (first) { out.id = 'flc-skip'; out.textContent = tr('Passer', 'Skip') }
  else iconButton(out, 'x', tr('Fermer', 'Close'))
  out.addEventListener('click', dismiss)
  head.append(make('h3', 'asm-title', title), out)
  const body = make('div', 'asm-body')

  /** An error, said under what failed. */
  const errorLine = (): { el: HTMLElement; say: (msg: string) => void } => {
    const el = make('p', 'asm-err')
    el.setAttribute('role', 'alert')
    el.hidden = true
    return { el, say: (msg) => { el.textContent = msg; el.hidden = !msg } }
  }
  const section = (name: string, ...parts: HTMLElement[]): HTMLElement => {
    const one = make('section', 'asm-sec')
    one.append(make('h4', '', name), ...parts)
    return one
  }

  // ---- a voice room in one click
  const quickErr = errorLine()
  const quick = make('button', 'asm-quick') as HTMLButtonElement
  quick.id = 'flc-quick-voice'
  quick.type = 'button'
  const quickName = make('strong')
  const quickSaid = make('span', 'asm-quick-said')
  quickSaid.append(quickName, make('span', '', tr('Salon privé en 1 clic : tu entres en vocal et le lien Web est copié.', 'Private room in 1 click: join voice and copy a Web link for a friend.')))
  quick.innerHTML = `<span class="asm-quick-ico">${icon('audio-lines')}</span>${icon('chevron-right')}`
  quick.querySelector('.asm-quick-ico')!.after(quickSaid)
  const quickIdle = (): void => { quick.disabled = false; quickName.textContent = tr('Lancer un salon vocal', 'Start a voice room') }
  quickIdle()
  quick.addEventListener('click', () => {
    if (busy) return
    busy = true
    quick.disabled = true
    quickErr.say('')
    quickName.textContent = tr('Création…', 'Creating…')
    void launchQuickVoiceRoom({
      fromOnboarding: first,
      onDone: () => { if (first) leave('created'); else close() },
      onError: (msg) => { if (closed) showNoticeToast(msg, 'warn'); else quickErr.say(msg) },
    }).finally(() => { busy = false; quickIdle() })
  })

  // ---- a new server
  const nameInput = make('input', 'asm-input') as HTMLInputElement
  nameInput.id = 'asm-name'
  nameInput.type = 'text'
  nameInput.maxLength = NAME_MAX
  nameInput.placeholder = tr('Nom du serveur', 'Server name')
  nameInput.setAttribute('aria-label', nameInput.placeholder)
  const seg = make('div', 'asm-seg')
  const option = (label: string, priv: boolean): HTMLButtonElement => {
    const b = make('button', 'asm-opt', label) as HTMLButtonElement
    b.type = 'button'
    b.addEventListener('click', () => { isPrivate = priv; paintAccess() })
    return b
  }
  const options = [option(tr('Privé, sur invitation', 'Private, invite only'), true), option(tr('Public', 'Public'), false)]
  const paintAccess = (): void => options.forEach((b, i) => {
    const on = isPrivate === (i === 0)
    b.classList.toggle('on', on)
    b.setAttribute('aria-pressed', String(on))
  })
  paintAccess()
  seg.append(...options)
  const createBtn = make('button', 'b b-main asm-submit') as HTMLButtonElement
  createBtn.type = 'button'
  const createIdle = (): void => { createBtn.disabled = false; createBtn.textContent = tr('Créer', 'Create') }
  createIdle()
  const createErr = errorLine()
  const doCreate = async (): Promise<void> => {
    if (busy) return
    const name = nameInput.value.trim()
    if (!name) { createErr.say(tr('Choisis un nom pour ton serveur.', 'Enter a name for your server.')); nameInput.focus(); return }
    busy = true
    createErr.say('')
    createBtn.disabled = true
    createBtn.textContent = tr('Création…', 'Creating…')
    try {
      const address = await createPlace(name, isPrivate ? 'private' : 'public')
      if (!accountState.inside) return
      const gone = closed
      leave('created')
      // Closed meanwhile: the server is there, one is not taken to it.
      if (gone) showNoticeToast(tr('Serveur créé : ', 'Server created: ') + name, 'info')
      else openSpace(address)
    } catch (err) {
      const classified = classifyCreatePlaceError(err)
      const msg = createPlaceErrorText(classified)
      trackOnboardingChoice('error')
      if (classified.reportCode) reportError(first ? 'onboarding_create' : 'add_space_create', classified.reportCode)
      if (!closed) createErr.say(msg)
      else if (accountState.inside) showNoticeToast(msg, 'warn')
    } finally {
      busy = false
      createIdle()
    }
  }
  createBtn.addEventListener('click', () => { void doCreate() })
  nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); void doCreate() } })
  const access = make('div', 'asm-line')
  access.append(seg, createBtn)

  // ---- an invitation, or the address of a server someone runs themselves
  const invInput = make('input', 'asm-input') as HTMLInputElement
  invInput.id = 'asm-invite'
  invInput.type = 'text'
  invInput.placeholder = tr("Lien d'invitation ou adresse d'un serveur", 'Invite link or server address')
  invInput.setAttribute('aria-label', invInput.placeholder)
  const joinBtn = make('button', 'b asm-join-btn', tr('Rejoindre', 'Join')) as HTMLButtonElement
  joinBtn.type = 'button'
  const joinErr = errorLine()
  /** A server that is not on Rooftop opens at its own address. */
  const openOwnServer = async (typed: string): Promise<void> => {
    const own = parseSelfHostUrl(typed)
    if (!own || baseKey(own.base) === baseKey(addresses.front)) { joinErr.say(badInvite()); return }
    const info = await fetchWithTimeout(`${own.base}/api/info`, {}, 8000)
      .then((r) => (r.ok ? r.json() as Promise<{ app?: string; places?: string }> : null)).catch(() => null)
    if (closed || !accountState.inside) return
    if (info?.app !== 'rooftop' || info.places) { joinErr.say(tr('Aucun serveur Rooftop détecté à cette adresse.', 'No Rooftop server found at that address.')); return }
    leave('selfhost')
    if (rooftop.platform !== 'web') { openElsewhere(own.base, own.invite); return }
    const target = `${own.base}/join?lang=${encodeURIComponent(lang)}${own.invite ? `#i=${encodeURIComponent(own.invite)}` : ''}`
    // Opened blank without `noopener`, which would return null, then cut from this page before it goes anywhere.
    const popup = window.open('', '_blank')
    if (popup) { popup.opener = null; popup.location.href = target } else location.assign(target)
  }
  const doJoin = async (): Promise<void> => {
    if (busy) return
    const raw = invInput.value.trim()
    const link = normalizeInviteHref(raw)
    if (!link) { joinErr.say(tr("Colle un lien d'invitation pour rejoindre.", 'Paste an invite link to join.')); invInput.focus(); return }
    busy = true
    joinErr.say('')
    joinBtn.disabled = true
    try {
      if (!shared) await within(findShared(), 8000)
      const server = await within(readServer(link), 10_000).catch(() => null)
      if (closed || !accountState.inside) return
      if (server && !elsewhere(server.base)) { leave('joined'); await askJoin(link) }
      else if (!server && isRooftopOwnedInviteHref(link, addresses.site, addresses.front)) joinErr.say(badInvite())
      else await openOwnServer(link)
    } catch {
      const msg = tr("Impossible d'ouvrir ce lien d'invitation.", 'Could not open that invite link.')
      if (closed) showNoticeToast(msg, 'warn')
      else joinErr.say(msg)
    } finally {
      busy = false
      joinBtn.disabled = false
    }
  }
  joinBtn.addEventListener('click', () => { void doJoin() })
  invInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); void doJoin() } })
  const joinRow = make('div', 'asm-line')
  joinRow.append(invInput, joinBtn)

  // ---- shortcut to the full-pane Discover (/list) directory
  const discoverRow = make('button', 'asm-discover-btn') as HTMLButtonElement
  discoverRow.type = 'button'
  discoverRow.innerHTML = `<span class="asm-disc-ico">${icon('globe')}</span><span class="asm-disc-lbl">${tr('Parcourir les serveurs publics', 'Browse public servers')}</span><span class="asm-disc-slash">/list</span><span class="asm-disc-chev">${icon('chevron-right')}</span>`
  discoverRow.addEventListener('click', () => {
    if (busy) return
    leave('explore')
    lootPanel.close()
    shell.closeHome()
    discoverPanel.open()
    paint()
  })

  body.append(
    quick, quickErr.el,
    section(tr('Créer un serveur', 'Create a server'), nameInput, access, createErr.el),
    section(tr('Rejoindre', 'Join'), joinRow, joinErr.el),
    ...(!isStandaloneServer() ? [discoverRow] : []),
  )
  card.append(head, body)
  backdrop.append(card)
  document.body.append(backdrop)
  document.addEventListener('keydown', onKey)
  if (first) trackOnboardingChoice('shown')
}
