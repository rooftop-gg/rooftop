/**
 * The window that deletes one's account: what goes, then, on the hosted service, why. Answering is optional and the delete
 * button never waits for it. What was typed is kept as long as the page is open: a new code to give first loses nothing.
 */
import type { GoodbyeAnswer, GoodbyeReason } from '../../shared/account-client'
import { glyphButton, textButton } from './buttons'
import { el } from './element'
import { icon } from './icons'
import { t } from './words'

const WHY_MAX = 500
/** How long the page says the account is gone, before it starts again. */
export const GONE_SHOWS_MS = 1800

/** How a deletion went: gone, nothing deleted and the page goes elsewhere (a code to give first, another account), or the words of a refusal. */
export type Erased = 'gone' | 'elsewhere' | { refused: string }

const picked = new Set<GoodbyeReason>()
let typed = ''
let open = false

/** `ask`: what the service says of the question; without it, nothing is asked. `erase` deletes the account, with the answer. */
export function showGoodbye(ask: { mail: boolean } | undefined, erase: (answer: GoodbyeAnswer) => Promise<Erased>): void {
  if (open) return
  open = true
  let busy = false
  const dialog = el('dialog', 'rate-shade bye')
  dialog.tabIndex = -1
  dialog.setAttribute('aria-labelledby', 'bye-title')
  dialog.setAttribute('aria-describedby', 'bye-what')
  const card = el('div', 'rate-card')
  const inside = el('div', 'rate-in')
  const cancel = (): void => { if (!busy) dialog.close() }

  const words = el('div', 'rate-tx')
  const title = el('b', '', t.deleteTitle)
  title.id = 'bye-title'
  const what = el('span', 'rate-sub', t.deleteWhat)
  what.id = 'bye-what'
  words.append(title, what)
  const head = el('div', 'rate-hd')
  head.append(words, glyphButton('rate-x', 'x', t.close, cancel))
  const more = el('div', 'rate-more on')

  const answered = (): boolean => !!ask && (picked.size > 0 || !!typed.trim())
  if (ask) {
    const label = el('label', '', `${t.byeWhy} `)
    label.htmlFor = 'bye-text'
    label.append(el('small', '', t.byeOptional))
    const note = el('span', 'rate-sub')
    note.setAttribute('aria-live', 'polite')
    const say = (): void => {
      const line = !ask.mail ? '' : answered() ? t.byeNoMail : t.byeMail
      if (note.textContent !== line) note.textContent = line
    }
    const chips = el('div', 'rate-chips')
    chips.setAttribute('role', 'group')
    chips.setAttribute('aria-label', t.byeWhy)
    for (const reason of Object.keys(t.byeReasons) as GoodbyeReason[]) {
      const chip = textButton('rate-chip', t.byeReasons[reason], () => { if (!picked.delete(reason)) picked.add(reason); show(); say() })
      const show = (): void => { chip.classList.toggle('on', picked.has(reason)); chip.setAttribute('aria-pressed', String(picked.has(reason))) }
      show()
      chips.append(chip)
    }
    const text = el('textarea')
    text.id = 'bye-text'
    text.maxLength = WHY_MAX
    text.placeholder = t.byePlaceholder
    text.value = typed
    text.addEventListener('input', () => { typed = text.value; say() })
    say()
    more.append(label, chips, text)
    if (ask.mail) more.append(note)
  }
  const refusal = el('p', 'bye-refused')
  refusal.setAttribute('role', 'alert')
  const no = textButton('b b-soft b-sm', t.cancel, cancel)
  no.autofocus = true
  const yes = textButton('b b-danger b-sm', t.accountGoneDo, () => { void go() })
  const act = el('div', 'rate-act')
  act.append(no, yes)
  more.append(refusal, act)

  // The keys stay in the window while its buttons rest.
  const hold = (on: boolean): void => { busy = on; if (on) dialog.focus(); no.disabled = on; yes.disabled = on }
  const go = async (): Promise<void> => {
    const thanks = answered()
    hold(true)
    refusal.textContent = ''
    const end = await erase(!thanks ? {} : { ...(picked.size ? { reasons: [...picked] } : {}), ...(typed.trim() ? { why: typed.trim() } : {}) }).catch((): Erased => ({ refused: t.accountDown }))
    hold(false)
    if (end === 'elsewhere') { dialog.close(); return }
    if (end !== 'gone') { refusal.textContent = end.refused; yes.focus(); return }
    const done = el('div', 'rate-thanks')
    done.setAttribute('role', 'status')
    done.innerHTML = icon('check')
    title.textContent = thanks ? `${t.byeDeleted} ${t.byeThanks}` : t.byeDeleted
    done.append(title)
    dialog.removeAttribute('aria-describedby')
    card.replaceChildren(done)
    setTimeout(() => dialog.close(), GONE_SHOWS_MS)
  }

  // Escape is « cancel », and the app behind does not hear it. The back gesture of a phone comes as `cancel` alone.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  })
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault() })
  dialog.addEventListener('pointerdown', (event) => { if (event.target === dialog) cancel() })
  dialog.addEventListener('close', () => {
    // A phone may close it all the same: it stays until the service has answered.
    if (busy) { dialog.showModal(); return }
    open = false
    dialog.remove()
  })
  inside.append(head, more)
  card.append(inside)
  dialog.append(card)
  document.body.append(dialog)
  dialog.showModal()
}
