/**
 * The 0-5 note after voice: « C'était comment ? » in the middle of the screen, over a lightly darkened app that stays usable.
 * The server decides when it shows (shared/protocol/reports.ts, RateServer); this only shows it and says what came of it.
 * A click on a number keeps the note; then a word, or for 0 to 2 what went wrong. Without any click it goes after 20 s
 * (paused while the mouse is on it); a click beside it or Escape is « later ». Whatever closes it, the ask is answered once:
 * `rate` once a number was clicked (with what was typed so far), `rate_skip` otherwise.
 */
import { RATE_REASONS, RATE_TEXT_MAX, type RateClient, type RateReason } from '../../shared/protocol'
import { icon } from './icons'
import { t } from './words'

/** Without any click, the card goes after this long. */
export const RATE_LEAVES_MS = 20_000

let open: { close: () => void } | null = null

/** Shows the card for this ask, unless one is already up; resolves once it is gone. */
export function showRate(ask: string, send: (message: RateClient) => void, sub = ''): Promise<void> {
  if (open) { send({ t: 'rate_skip', ask }); return Promise.resolve() }
  return new Promise((resolve) => {
    const shade = document.createElement('div')
    shade.className = 'rate-shade'
    shade.innerHTML = `<div class="rate-card" role="dialog" aria-modal="false" aria-labelledby="rate-title">
      <div class="rate-in">
        <div class="rate-hd"><div class="rate-tx"><b id="rate-title"></b><span class="rate-sub"></span></div><button type="button" class="rate-x"></button></div>
        <div class="rate-scale">${[0, 1, 2, 3, 4, 5].map((v) => `<button type="button" data-v="${v}">${v}</button>`).join('')}</div>
        <div class="rate-ends"><span></span><span></span></div>
        <div class="rate-more"></div>
      </div>
      <div class="rate-bar"></div>
    </div>`
    const card = shade.querySelector<HTMLElement>('.rate-card')!
    shade.querySelector('#rate-title')!.textContent = t.rateTitle
    const subEl = shade.querySelector<HTMLElement>('.rate-sub')!
    if (sub) subEl.textContent = sub
    else subEl.remove()
    const x = shade.querySelector<HTMLButtonElement>('.rate-x')!
    x.innerHTML = icon('x')
    x.title = t.rateClose
    x.setAttribute('aria-label', t.rateClose)
    const [low, high] = shade.querySelectorAll<HTMLElement>('.rate-ends span')
    low!.textContent = t.rateLow
    high!.textContent = t.rateHigh
    const bar = shade.querySelector<HTMLElement>('.rate-bar')!
    bar.style.animationDuration = `${RATE_LEAVES_MS}ms`
    const scale = shade.querySelector<HTMLElement>('.rate-scale')!
    const more = shade.querySelector<HTMLElement>('.rate-more')!

    let score: number | null = null
    const reasons = new Set<RateReason>()
    let text: HTMLTextAreaElement | null = null
    let done = false
    /** Sent already (Envoyer): whatever closes it next says nothing more. */
    let sent = false
    const close = (): void => {
      if (done) return
      done = true
      open = null
      removeEventListener('keydown', onKey, true)
      removeEventListener('pointerdown', onBeside, true)
      if (!sent) {
        if (score === null) send({ t: 'rate_skip', ask })
        else send(rateOf(ask, score, reasons, text?.value ?? ''))
      }
      shade.classList.add('out')
      setTimeout(() => { shade.remove(); resolve() }, 300)
    }
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    addEventListener('keydown', onKey, true)
    bar.addEventListener('animationend', () => { if (score === null) close() })
    // Beside the card is « later »: the shade lets clicks through, the app behind stays usable and that click does what it was for.
    const onBeside = (event: PointerEvent): void => { if (!card.contains(event.target as Node)) close() }
    addEventListener('pointerdown', onBeside, true)
    x.onclick = () => close()

    scale.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-v]')
      if (!button || score !== null) return
      score = Number(button.dataset.v)
      bar.remove()
      scale.classList.add('done')
      button.classList.add('on', score <= 2 ? 'lo' : score === 3 ? 'mid' : 'hi')
      const saved = document.createElement('span')
      saved.className = 'rate-saved'
      saved.innerHTML = icon('check')
      saved.append(t.rateSaved(score))
      const label = document.createElement('label')
      label.textContent = score <= 2 ? t.rateWhat : `${t.rateWord} `
      if (score > 2) { const hint = document.createElement('small'); hint.textContent = t.rateWordHint; label.append(hint) }
      more.append(saved, label)
      if (score <= 2) {
        const chips = document.createElement('div')
        chips.className = 'rate-chips'
        for (const reason of RATE_REASONS) {
          const chip = document.createElement('button')
          chip.type = 'button'
          chip.className = 'rate-chip'
          chip.textContent = t.rateReasons[reason]
          chip.onclick = () => {
            if (reasons.has(reason)) reasons.delete(reason)
            else reasons.add(reason)
            chip.classList.toggle('on', reasons.has(reason))
          }
          chips.append(chip)
        }
        more.append(chips)
      }
      text = document.createElement('textarea')
      text.maxLength = RATE_TEXT_MAX
      text.placeholder = score <= 2 ? t.rateWhatPlaceholder : t.rateWordPlaceholder
      const act = document.createElement('div')
      act.className = 'rate-act'
      const skip = document.createElement('button')
      skip.type = 'button'
      skip.className = 'b b-soft b-sm'
      skip.textContent = t.rateSkip
      skip.onclick = () => close()
      const go = document.createElement('button')
      go.type = 'button'
      go.className = 'b b-main b-sm'
      go.innerHTML = icon('send')
      go.append(t.rateSend)
      go.onclick = () => {
        send(rateOf(ask, score!, reasons, text?.value ?? ''))
        sent = true
        card.innerHTML = `<div class="rate-thanks">${icon('check')}</div>`
        card.querySelector('.rate-thanks')!.append(t.rateThanks)
        setTimeout(close, 1600)
      }
      act.append(skip, go)
      more.append(text, act)
      more.classList.add('on')
    })
    document.body.append(shade)
    open = { close: () => close() }
  })
}

/** The card is let go when the app must go on without it (signing out, for one): what it holds is answered as if closed. */
export function closeRate(): void { open?.close() }

const rateOf = (ask: string, score: number, reasons: Set<RateReason>, text: string): RateClient => {
  const words = text.trim().slice(0, RATE_TEXT_MAX)
  const picked = score <= 2 ? [...reasons] : []
  return { t: 'rate', ask, score, ...(picked.length ? { reasons: picked } : {}), ...(words ? { text: words } : {}) }
}
