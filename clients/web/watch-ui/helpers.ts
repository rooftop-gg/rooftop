/** Small helpers of the watch stage: building an element, and a time as it is shown. */
import { el } from '../element'
import { iconTextButton } from '../buttons'
import type { WatchStageState } from './types'

export { el }

export function fmtTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function fmtTwitchTime(sec: number): string {
  const s = Math.max(0, Math.min(86400, Math.floor(sec || 0)))
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m${s % 60}s`
}

type SourceTab = NonNullable<WatchStageState['launcherTab']>

/** The two sources one can start, side by side: the radio, or a video. */
export function sourceTabs(tr: (fr: string, en: string) => string, active: SourceTab, choose: (tab: SourceTab) => void): HTMLElement {
  const tab = (id: SourceTab, iconName: string, label: string): HTMLButtonElement => {
    const button = iconTextButton(`b b-sm wt-tab${active === id ? ' active' : ''}`, iconName, label, () => choose(id))
    return button
  }
  const tabs = el('div', 'wt-tabs')
  tabs.append(
    tab('radio', 'music', tr('Radio · En fond', 'Radio · Background')),
    tab('youtube', 'film', tr('YouTube / Twitch', 'YouTube / Twitch')),
  )
  return tabs
}
