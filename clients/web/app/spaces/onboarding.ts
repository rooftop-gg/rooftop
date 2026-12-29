/** Push notification permission pre-prompt sheet. */
import { icon } from '../../icons'
import { glyphButton } from '../../buttons'
import { t } from '../../words'
import { $, kept, make, rooftop } from '../core'
import '../shell'
import {
  askNotifyLater, NOTIFY, paint, presenceState, showNoticeToast, showPermissionBlockedToast,
} from '../index'

export let sotaModalMode: null | 'push' = null
let pushPromptBusy = false

export function closeSotaModal(deferPush = false): void {
  if (sotaModalMode === 'push' && deferPush) askNotifyLater()
  sotaModalMode = null
  pushPromptBusy = false
  const host = $('#sotamodal')
  host.hidden = true
  host.replaceChildren()
  paint()
}

export function openPushPrePrompt(): void {
  sotaModalMode = 'push'
  pushPromptBusy = false
  paintSotaModal()
}

function sotaPushBullets(): HTMLElement {
  const list = make('div', 'sota-bullets')
  const items: Array<[string, string]> = [
    ['message-square', t.pushSheetB1],
    ['phone', t.pushSheetB2],
    ['bell-off', t.pushSheetB3],
  ]
  for (const [icoName, text] of items) {
    const row = make('div', 'sota-bullet')
    const ico = make('i', 'sota-bullet-ico')
    ico.innerHTML = icon(icoName)
    row.append(ico, make('span', '', text))
    list.append(row)
  }
  return list
}

/** The button that asks the browser to let notifications through, then closes the window. */
function pushEnableButton(label: string): HTMLButtonElement {
  const enableBtn = make('button', 'b b-main sota-primary', pushPromptBusy ? t.pushTesting : label)
  enableBtn.type = 'button'
  enableBtn.disabled = pushPromptBusy
  enableBtn.addEventListener('click', async () => {
    if (pushPromptBusy) return
    pushPromptBusy = true
    paintSotaModal()
    askNotifyLater()
    kept.set(NOTIFY, '')
    const state = await rooftop.notifyAsk().catch(() => rooftop.notifyState())
    presenceState.lastPermState = state
    pushPromptBusy = false
    closeSotaModal(false)
    if (state === 'granted') showNoticeToast(t.pushEnabledToast, 'info')
    else if (state === 'denied') showPermissionBlockedToast('notify')
  })
  return enableBtn
}

export function paintSotaModal(): void {
  const host = $('#sotamodal')
  if (!sotaModalMode) { host.hidden = true; host.replaceChildren(); return }
  host.hidden = false

  const cardEl = make('div', 'sota-card is-push')
  cardEl.setAttribute('role', 'dialog')
  cardEl.setAttribute('aria-modal', 'true')

  const top = make('div', 'sota-top')
  const closeBtn = glyphButton('b b-quiet b-icon b-sm', 'x', t.close, () => closeSotaModal(true))
  top.append(make('span', ''), closeBtn)

  const hero = make('div', 'sota-hero-ico')
  hero.innerHTML = icon('bell')

  const title = make('h3', 'sota-title', t.pushSheetTitle)
  const sub = make('p', 'sota-sub', t.pushSheetSub)

  const actions = make('div', 'sota-acts')
  const enableBtn = pushEnableButton(t.pushSheetEnable)

  const laterBtn = make('button', 'b b-quiet sota-secondary', t.pushSheetLater)
  laterBtn.type = 'button'
  laterBtn.disabled = pushPromptBusy
  laterBtn.addEventListener('click', () => closeSotaModal(true))

  actions.append(enableBtn, laterBtn)
  cardEl.append(top, hero, title, sub, sotaPushBullets(), actions)
  host.replaceChildren(cardEl)
}

$('#sotamodal').addEventListener('click', (event) => {
  if (event.target === $('#sotamodal')) closeSotaModal(true)
})
