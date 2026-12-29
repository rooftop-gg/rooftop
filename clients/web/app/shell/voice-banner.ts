/** The live call's strip under the top bar, shown while one is in voice and looking elsewhere. */
import { icon } from '../../icons'
import { tr } from '../../words'
import { make } from '../core'
import { stampVoiceTimer } from '../voice/voice-timer'
import { button } from './dom'
import type { ShellDeps } from './types'

export function createVoiceBanner(deps: ShellDeps, closeHome: () => void): { paint: (away: boolean) => void } {
  const win = document.querySelector<HTMLElement>('#win')!
  const banner = make('div', 'voicebanner')
  banner.id = 'voicebanner'
  banner.dataset.feature = 'chrome.voice_return_banner'
  banner.hidden = true
  banner.setAttribute('role', 'region')
  const left = make('div', 'vb-left')
  const eq = make('span', 'vb-eq')
  eq.setAttribute('aria-hidden', 'true')
  eq.append(make('i'), make('i'), make('i'))
  const kind = make('span', 'vb-kind')
  const sep = make('span', 'vb-sep', '·')
  const text = make('span', 'vb-text')
  const server = make('span', 'vb-server')
  server.hidden = true
  const timer = make('span', 'vb-timer')
  timer.hidden = true
  const count = make('span', 'vb-count')
  left.append(eq, kind, sep, text, server, timer, count)
  const acts = make('div', 'vb-acts')
  const ping = button('vb-ping', 'b vb-ping')
  ping.innerHTML = `${icon('audio-lines')}<span></span>`
  const signal = ping.querySelector('span')!
  const mic = button('vb-mic', 'b b-icon vb-btn')
  const head = button('vb-head', 'b b-icon vb-btn')
  const leave = button('vb-leave', 'b b-icon vb-btn danger')
  const back = button('vb-return', 'b vb-return')
  banner.setAttribute('aria-label', tr('Appel vocal en cours', 'Active voice call'))
  leave.innerHTML = icon('hang-up')
  leave.title = tr('Quitter le vocal', 'Leave voice')
  back.innerHTML = `<span>${tr('Revenir', 'Return')}</span>${icon('arrow-right')}`
  ping.title = tr('Infos de connexion', 'Connection info')
  ping.setAttribute('aria-label', ping.title)
  acts.append(ping, mic, head, leave, back)
  banner.append(make('i', 'vb-rail'), left, acts)
  document.querySelector<HTMLElement>('.ui')!.append(banner)

  const goBack = (): void => { closeHome(); deps.backToVoice() }
  banner.addEventListener('click', (ev) => {
    if (!(ev.target as HTMLElement | null)?.closest('.vb-acts')) goBack()
  })
  ping.addEventListener('click', (ev) => { ev.stopPropagation(); deps.openConnectionInfo(ping) })
  mic.addEventListener('click', (ev) => { ev.stopPropagation(); deps.toggleMic() })
  head.addEventListener('click', (ev) => { ev.stopPropagation(); deps.toggleHead() })
  leave.addEventListener('click', (ev) => { ev.stopPropagation(); deps.leaveVoice() })
  back.addEventListener('click', (ev) => { ev.stopPropagation(); goBack() })

  let shownSig = ''
  return {
    /** `away`: the call's own room or conversation is not the one on screen. */
    paint(away) {
      const vb = away ? deps.voiceBanner() : null
      banner.hidden = !vb
      win.classList.toggle('has-vbanner', !!vb)
      if (!vb) {
        shownSig = ''
        stampVoiceTimer(timer, null)
        return
      }
      const sig = JSON.stringify(vb)
      if (sig === shownSig) return
      shownSig = sig
      eq.classList.toggle('idle', vb.muted || vb.deafened)
      kind.textContent = vb.isCall ? tr('En appel', 'In call') : tr('En vocal', 'In voice')
      text.textContent = vb.label
      if (vb.serverName) {
        server.textContent = `· ${vb.serverName}`
        server.hidden = false
      } else {
        server.textContent = ''
        server.hidden = true
      }
      stampVoiceTimer(timer, vb.startedAt)
      count.textContent = tr(`${vb.count} en vocal`, `${vb.count} live`)
      ping.className = `b vb-ping ${vb.quality}`
      const link = vb.mediaState === 'connecting' ? tr('Connexion…', 'Connecting…')
        : vb.mediaState === 'reconnecting' ? tr('Reconnexion…', 'Reconnecting…')
          : vb.pingMs != null ? `${vb.pingMs} ms` : 'OK'
      if (signal.textContent !== link) signal.textContent = link
      mic.hidden = !vb.showControls
      head.hidden = !vb.showControls
      leave.hidden = !vb.showControls
      mic.classList.toggle('off', vb.muted)
      if (!mic.childElementCount || mic.dataset.state !== String(vb.muted)) {
        mic.dataset.state = String(vb.muted)
        mic.innerHTML = icon(vb.muted ? 'mic-off' : 'mic')
      }
      mic.title = vb.muted ? tr('Réactiver le micro', 'Unmute mic') : tr('Couper le micro', 'Mute mic')
      head.classList.toggle('off', vb.deafened)
      if (!head.childElementCount || head.dataset.state !== String(vb.deafened)) {
        head.dataset.state = String(vb.deafened)
        head.innerHTML = icon(vb.deafened ? 'headphone-off' : 'headphones')
      }
      head.title = vb.deafened ? tr('Réactiver le son', 'Undeafen') : tr('Couper le son', 'Deafen')
    },
  }
}
