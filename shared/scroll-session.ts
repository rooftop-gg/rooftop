/**
 * Canonical SOTA 2026 cross-platform viewport scroll session & contract helpers.
 *
 * Invariant: scroll position belongs to a logical content identity `(surface, scope)`,
 * NEVER to a reused UI widget, and is mutated by a single writer tagged with a
 * monotonic generation token and explicit `ScrollCause`.
 */

export type ScrollCause = 'user' | 'restore' | 'reset' | 'jump' | 'follow_tail'

export interface ChatScrollSnapshot {
  pinnedBottom: boolean
  anchorId: number | null
  offsetInItem: number
  scrollTop: number
  seq: number
}

export interface ChatEnterDecision {
  mode: 'pinned_bottom' | 'anchored'
  anchorId: number | null
  offsetInItem: number
  scrollTop: number
  animated: false
  generation: number
  shouldFollowOnInit: false
}

export interface ActiveJump {
  scope: string
  targetId: number
  generation: number
}

export interface CauseGates {
  allowScrollbarReveal: boolean
  allowLoadOlder: boolean
  allowBannerCollapse: boolean
}

export const DEFAULT_SCROLL_LRU_CAP = 256

/** Canonical normalized server/space key so URL casing or trailing slashes never split scroll state. */
export function normalizeScrollServerKey(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

/** Canonical chat conversation scope key. */
export function chatScrollScope(isDm: boolean, serverUrl: string, targetId: string): string {
  if (isDm) return `dm:${targetId}`
  return `room:${normalizeScrollServerKey(serverUrl)}:${targetId}`
}

/** Programmatic scroll writes (restore/reset/jump/follow_tail) must never trigger user-input side effects. */
export function scrollCauseGates(cause: ScrollCause): CauseGates {
  const isUser = cause === 'user'
  return {
    allowScrollbarReveal: isUser,
    allowLoadOlder: isUser,
    allowBannerCollapse: isUser,
  }
}

/**
 * Resolves a saved message anchor ID against the currently loaded list of ordered message IDs.
 * If the exact anchor was deleted while away, falls back cleanly to the first surviving neighbor
 * after it (or the nearest preceding message), with `offsetInItem = 0`.
 */
export function resolveAnchorTarget(
  visibleIds: readonly number[],
  anchorId: number | null,
  offsetInItem: number,
): { index: number; id: number; offsetInItem: number } | null {
  if (anchorId === null || visibleIds.length === 0) return null
  const exact = visibleIds.indexOf(anchorId)
  if (exact >= 0) {
    return { index: exact, id: anchorId, offsetInItem: Math.max(0, offsetInItem) }
  }
  // Anchor deleted: pick the first surviving message after it (visually closest downward),
  // or fall back to the last message before it.
  for (let i = 0; i < visibleIds.length; i += 1) {
    if (visibleIds[i]! > anchorId) {
      return { index: i, id: visibleIds[i]!, offsetInItem: 0 }
    }
  }
  const lastIdx = visibleIds.length - 1
  return { index: lastIdx, id: visibleIds[lastIdx]!, offsetInItem: 0 }
}

/**
 * Pure decision for incoming message arrivals on any chat client:
 * returns `'follow_tail'` ONLY when a genuinely newer message (`newestId > lastKnownId && lastKnownId > 0`)
 * arrives while pinned to bottom, not jumping, not dragging, and at present (`!hasNewer`).
 */
export function incomingMessageScrollAction(params: {
  lastKnownId: number
  newestId: number
  pinnedBottom: boolean
  hasNewer: boolean
  isJumping: boolean
  isDragging: boolean
}): 'follow_tail' | 'none' {
  const { lastKnownId, newestId, pinnedBottom, hasNewer, isJumping, isDragging } = params
  if (lastKnownId <= 0 || newestId <= lastKnownId) return 'none'
  if (!pinnedBottom || hasNewer || isJumping || isDragging) return 'none'
  return 'follow_tail'
}

/** Bounded LRU insertion helper for any scoped scroll memory map. */
export function insertBoundedScrollLru<V extends { seq: number }>(
  map: Map<string, V>,
  key: string,
  val: V,
  cap = DEFAULT_SCROLL_LRU_CAP,
): void {
  map.set(key, val)
  while (map.size > cap) {
    let oldestKey: string | null = null
    let oldestSeq = Infinity
    for (const [k, v] of map) {
      if (v.seq < oldestSeq) {
        oldestSeq = v.seq
        oldestKey = k
      }
    }
    if (oldestKey === null) break
    map.delete(oldestKey)
  }
}

/**
 * Canonical cross-platform scroll session coordinator implementing `shared/scroll-contract.json`.
 */
export class ViewportScrollSession {
  private readonly cap: number
  private seq = 0
  private generation = 0
  private activeChatScope: string | null = null
  private activeChatMode: 'pinned_bottom' | 'anchored' = 'pinned_bottom'
  private activeChatAnchorId: number | null = null
  private activeChatOffsetInItem = 0
  private activeChatLastKnownId = 0
  private seenOutboxNonces = new Set<string>()
  private activeJump: ActiveJump | null = null
  private readonly chatMemory = new Map<string, ChatScrollSnapshot>()
  private readonly surfaceScopes = new Map<string, string>()
  private readonly surfaceOffsets = new Map<string, { offset: number; seq: number }>()

  constructor(cap = DEFAULT_SCROLL_LRU_CAP) {
    this.cap = Math.max(1, cap)
  }

  get currentGeneration(): number {
    return this.generation
  }

  get currentChatScope(): string | null {
    return this.activeChatScope
  }

  get currentChatMode(): 'pinned_bottom' | 'anchored' {
    return this.activeChatMode
  }

  get currentChatAnchor(): { anchorId: number | null; offsetInItem: number } {
    return { anchorId: this.activeChatAnchorId, offsetInItem: this.activeChatOffsetInItem }
  }

  /** Enter a chat room/DM scope. Atomically bumps generation and cancels any prior jump. */
  enterChat(scope: string, newestId: number, pendingNonces: readonly string[]): ChatEnterDecision {
    this.generation += 1
    this.activeJump = null
    this.activeChatScope = scope
    this.activeChatLastKnownId = Math.max(0, newestId)
    this.seenOutboxNonces = new Set(pendingNonces)

    const saved = this.chatMemory.get(scope)
    if (saved && !saved.pinnedBottom) {
      this.activeChatMode = 'anchored'
      this.activeChatAnchorId = saved.anchorId
      this.activeChatOffsetInItem = saved.offsetInItem
      return {
        mode: 'anchored',
        anchorId: saved.anchorId,
        offsetInItem: saved.offsetInItem,
        scrollTop: saved.scrollTop,
        animated: false,
        generation: this.generation,
        shouldFollowOnInit: false,
      }
    }
    this.activeChatMode = 'pinned_bottom'
    this.activeChatAnchorId = null
    this.activeChatOffsetInItem = 0
    return {
      mode: 'pinned_bottom',
      anchorId: null,
      offsetInItem: 0,
      scrollTop: 0,
      animated: false,
      generation: this.generation,
      shouldFollowOnInit: false,
    }
  }

  /** Record a genuine user scroll in the active chat scope. */
  recordUserChatScroll(
    scope: string,
    pinnedBottom: boolean,
    anchorId: number | null,
    offsetInItem: number,
    scrollTop: number,
  ): void {
    this.seq += 1
    const snap: ChatScrollSnapshot = pinnedBottom
      ? { pinnedBottom: true, anchorId: null, offsetInItem: 0, scrollTop: 0, seq: this.seq }
      : {
          pinnedBottom: false,
          anchorId,
          offsetInItem: Math.max(0, offsetInItem),
          scrollTop: Math.max(0, scrollTop),
          seq: this.seq,
        }
    insertBoundedScrollLru(this.chatMemory, scope, snap, this.cap)
    if (this.activeChatScope === scope) {
      this.activeChatMode = pinnedBottom ? 'pinned_bottom' : 'anchored'
      this.activeChatAnchorId = snap.anchorId
      this.activeChatOffsetInItem = snap.offsetInItem
    }
  }

  /** Arm a jump settle strictly tied to the current scope and generation. */
  armJump(scope: string, targetId: number): ActiveJump {
    this.activeJump = { scope, targetId, generation: this.generation }
    if (this.activeChatScope === scope) {
      this.activeChatMode = 'anchored'
      this.activeChatAnchorId = targetId
      this.activeChatOffsetInItem = 0
    }
    return this.activeJump
  }

  /** True only if `jump` still matches both active scope AND current generation. */
  isJumpValid(jump: ActiveJump): boolean {
    return (
      this.activeJump !== null
      && this.activeJump.generation === this.generation
      && jump.generation === this.generation
      && this.activeChatScope === jump.scope
    )
  }

  /** Process an incoming message on `scope`. Never yanks scrolled-up readers or cached opens. */
  onIncomingMessage(params: {
    scope: string
    newestId: number
    hasNewer: boolean
    isJumping: boolean
    isDragging: boolean
  }): 'follow_tail' | 'none' {
    if (params.scope !== this.activeChatScope) return 'none'
    const action = incomingMessageScrollAction({
      lastKnownId: this.activeChatLastKnownId,
      newestId: params.newestId,
      pinnedBottom: this.activeChatMode === 'pinned_bottom',
      hasNewer: params.hasNewer,
      isJumping: params.isJumping || this.activeJump !== null,
      isDragging: params.isDragging,
    })
    if (params.newestId > this.activeChatLastKnownId) {
      this.activeChatLastKnownId = params.newestId
    }
    return action
  }

  /**
   * Process an outbox update for `scope`.
   * Returns `true` ONLY when a brand-new nonce (not present on open/previous update) is added.
   */
  onOutboxUpdate(scope: string, pendingNonces: readonly string[]): boolean {
    if (scope !== this.activeChatScope) return false
    const added = pendingNonces.some((n) => !this.seenOutboxNonces.has(n))
    this.seenOutboxNonces = new Set(pendingNonces)
    if (added) {
      this.activeJump = null
      this.activeChatMode = 'pinned_bottom'
      this.activeChatAnchorId = null
      this.activeChatOffsetInItem = 0
      this.recordUserChatScroll(scope, true, null, 0, 0)
    }
    return added
  }

  /** Enter a non-chat scrollable surface/scope (e.g. sidebar per server, members per server, settings tab). */
  enterSurface(surface: string, scope: string): number {
    this.surfaceScopes.set(surface, scope)
    const composite = `${surface}::${scope}`
    return this.surfaceOffsets.get(composite)?.offset ?? 0
  }

  /** Record a genuine user scroll offset for a `(surface, scope)` pair. */
  recordUserSurfaceScroll(surface: string, scope: string, offset: number): void {
    this.seq += 1
    const composite = `${surface}::${scope}`
    insertBoundedScrollLru(
      this.surfaceOffsets,
      composite,
      { offset: Math.max(0, offset), seq: this.seq },
      this.cap,
    )
  }

  /** Read the saved offset for the currently active scope of `surface`. */
  currentSurfaceOffset(surface: string): number {
    const scope = this.surfaceScopes.get(surface)
    if (!scope) return 0
    return this.surfaceOffsets.get(`${surface}::${scope}`)?.offset ?? 0
  }

  /** Clear all per-account/session scroll memory on sign-out. */
  clearAll(): void {
    this.generation += 1
    this.activeChatScope = null
    this.activeJump = null
    this.chatMemory.clear()
    this.surfaceScopes.clear()
    this.surfaceOffsets.clear()
    this.seenOutboxNonces.clear()
  }
}
