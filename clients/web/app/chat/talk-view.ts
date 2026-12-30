/**
 * A conversation on screen: the box its lines are drawn in, and what goes with it (which conversation, how far one has
 * scrolled, the line being rewritten). Messages and the rooms' text are one, `mainView`; each open bubble (dm-dock.ts)
 * is another. Whatever acts on a line, or writes, is given its view: it never guesses it from what Messages shows.
 */
import { $, net } from '../core'
import { conversation, linesBox, searchState } from '../index'
import type { JumpSettleController } from './jump-guard'
import type { Composer } from './composer'

/** A conversation, or a room's text and the server it is on: what an action started here keeps until it ends. */
export interface Where { friend: string | null; channel: string | null; base: string }
/** The key of its draft, its reply and its files. */
export const whereKey = (where: Where): string => where.friend ? `dm:${where.friend}` : where.channel ? `room:${where.channel}` : ''
export const dmWhere = (id: string): Where => ({ friend: id, channel: null, base: '' })

/** One's own line rewritten where it stands: which line, in which conversation, and its field, kept across repaints. */
export interface Editing { id: number; where: Where; field: HTMLTextAreaElement }
/** How far one has read, and what a repaint must keep. Messages keeps its own in `searchState`. */
export interface TalkState {
  atTheEnd: boolean
  unreadBelow: number
  holdingEnd: boolean
  holdFrame: number
  lastLine: number
  paintedAway: boolean
  newSince: number | null | undefined
  editing: Editing | null
  dmJump: { with: string; id: number } | null
}
/** The way back to the last line: its button, and the scroll on its way there. */
export interface TalkScroll { smooth: boolean; timer: ReturnType<typeof setTimeout> | null; settle: JumpSettleController; wrap: HTMLElement; button: HTMLButtonElement }
export interface TalkView {
  readonly main: boolean
  /** The whole of it, its lines and where one writes. */
  readonly box: HTMLElement
  readonly lines: HTMLElement
  readonly where: () => Where
  readonly state: TalkState
  /** The lines drawn last time, by key (`m:<id>`, `day:<date>`, `p:<nonce>`), with what they were drawn from. */
  readonly cache: Map<string, { sig: string; el: HTMLElement }>
  cacheSig: string
  scroll: TalkScroll
  say: Composer
}

/** A view of one conversation; its scroll and where one writes are added by message-text.ts and composer.ts. */
export function talkView(box: HTMLElement, lines: HTMLElement, where: () => Where, state?: TalkState): TalkView {
  return {
    main: !!state,
    box,
    lines,
    where,
    state: state ?? {
      atTheEnd: true, unreadBelow: 0, holdingEnd: false, holdFrame: 0, lastLine: 0, paintedAway: false,
      newSince: null, editing: null, dmJump: null,
    },
    cache: new Map(),
    cacheSig: '',
    // Set right after, before anything is drawn in it.
    scroll: undefined!,
    say: undefined!,
  }
}

/** What Messages, or a room's text, shows now. */
const mainWhere = (): Where => {
  const friend = conversation()
  return { friend, channel: friend ? null : searchState.shownChannel, base: net.base }
}
export const mainView = talkView($('#talk'), linesBox, mainWhere, searchState)
/** Every view on screen: Messages, then the open bubbles. */
export const talkViews = new Set<TalkView>([mainView])
/** The view this element stands in, if any: a menu, a field or a key pressed there acts on that conversation. */
export function viewAt(el: Element | null): TalkView | undefined {
  for (const view of talkViews) if (el && view.box.contains(el)) return view
  return undefined
}
// ---- the conversation last touched: a press on it, its field, one of its lines. What is typed or pasted with the
// keyboard nowhere goes there, never to the one behind it.
let touched: TalkView = mainView
export const touchView = (view: TalkView): void => { touched = view }
/** Folded or closed, a bubble is no longer it: Messages, or the room's text, is again. */
export const touchedView = (): TalkView => (talkViews.has(touched) && touched.box.checkVisibility() ? touched : mainView)
for (const kind of ['pointerdown', 'focusin'] as const) document.addEventListener(kind, (event) => {
  const view = viewAt(event.target instanceof Element ? event.target : null)
  if (view) touchView(view)
}, true)
/** A line of a view, by its number: two conversations may each have a line with the same one. */
export const lineIn = (view: TalkView, id: number | string): HTMLElement | null =>
  view.lines.querySelector<HTMLElement>(`:scope > p[data-message="${id}"]`)
