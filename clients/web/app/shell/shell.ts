/** Puts the shell's parts together and draws them: the top bar, the live call's strip, a phone's tabs, the home. */
import { createBottomTabs } from './bottom-tabs'
import { createHome } from './home'
import { createTopBar } from './top-bar'
import type { Place, ShellDeps } from './types'
import { createVoiceBanner } from './voice-banner'

export function createShell(deps: ShellDeps): {
  paint: () => void
  openHome: (withLaunch?: boolean) => void
  ensureHome: () => void
  isHomeOpen: () => boolean
  closeHome: () => void
} {
  const go = { home: (withLaunch = false) => home.open(withLaunch), closeHome: () => home.close() }
  const topBar = createTopBar(deps, go)
  const voiceBanner = createVoiceBanner(deps, go.closeHome)
  const tabs = createBottomTabs(deps, go)
  const home = createHome(deps)
  let shownMe = ''

  function paint(): void {
    const inside = deps.inside()
    topBar.show(inside)
    if (!inside) {
      home.reset()
      voiceBanner.paint(false)
      tabs.hide()
      return
    }
    home.settle()
    const { open } = home.state
    const place: Place = open ? 'home' : deps.place()
    const inRoom = !open && deps.inRoom()
    const inVoiceStage = !open && deps.inActiveVoiceStage()
    topBar.paint(place, inRoom || (!open && deps.inDm()))
    voiceBanner.paint(!inVoiceStage && !deps.inActiveDmCall())
    tabs.paint(place)

    const me = JSON.stringify([deps.myName(), deps.myPhotoKey(), deps.myStatusTone(), deps.myPresence()])
    if (me !== shownMe) {
      shownMe = me
      tabs.paintMe()
    }
    if (!open) return
    home.paint()
  }

  return { paint, openHome: home.open, ensureHome: home.ensure, isHomeOpen: () => home.state.open, closeHome: home.close }
}
