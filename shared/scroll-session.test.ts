import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ViewportScrollSession,
  chatScrollScope,
  insertBoundedScrollLru,
  normalizeScrollServerKey,
  resolveAnchorTarget,
  scrollCauseGates,
  type ActiveJump,
  type ScrollCause,
} from './scroll-session'

const contract = JSON.parse(
  readFileSync(join(import.meta.dir, 'scroll-contract.json'), 'utf8'),
) as {
  version: number
  cases: Array<{
    id: string
    description: string
    steps: Array<Record<string, unknown>>
    expect: Record<string, unknown>
  }>
}

describe('shared/scroll-contract.json canonical cross-platform state machine', () => {
  test('contract declares >= 10 canonical cases', () => {
    expect(contract.version).toBe(1)
    expect(contract.cases.length).toBeGreaterThanOrEqual(10)
  })

  for (const tc of contract.cases) {
    test(`${tc.id}: ${tc.description}`, () => {
      const session = new ViewportScrollSession()
      let lastEnter: ReturnType<ViewportScrollSession['enterChat']> | null = null
      let lastIncoming: 'follow_tail' | 'none' | null = null
      let lastOutboxSnap: boolean | null = null
      let lastResolved: ReturnType<typeof resolveAnchorTarget> = null
      let armedJump: ActiveJump | null = null
      let lastSurfaceOffset: number | null = null
      let lastGates: ReturnType<typeof scrollCauseGates> | null = null

      for (const step of tc.steps) {
        switch (step.op) {
          case 'enter_chat':
            lastEnter = session.enterChat(
              String(step.scope),
              Number(step.newestId ?? 0),
              (step.pendingNonces as string[]) ?? [],
            )
            break
          case 'user_scroll_chat':
            session.recordUserChatScroll(
              String(step.scope),
              Boolean(step.pinnedBottom),
              step.anchorId === null || step.anchorId === undefined ? null : Number(step.anchorId),
              Number(step.offsetInItem ?? 0),
              Number(step.scrollTop ?? 0),
            )
            break
          case 'resolve_anchor':
            lastResolved = resolveAnchorTarget(
              (step.visibleIds as number[]) ?? [],
              session.currentChatAnchor.anchorId,
              session.currentChatAnchor.offsetInItem,
            )
            break
          case 'incoming_message':
            lastIncoming = session.onIncomingMessage({
              scope: String(step.scope),
              newestId: Number(step.newestId ?? 0),
              hasNewer: Boolean(step.hasNewer),
              isJumping: Boolean(step.isJumping),
              isDragging: Boolean(step.isDragging),
            })
            break
          case 'outbox_update':
            lastOutboxSnap = session.onOutboxUpdate(
              String(step.scope),
              (step.pendingNonces as string[]) ?? [],
            )
            break
          case 'arm_jump':
            armedJump = session.armJump(String(step.scope), Number(step.targetId))
            break
          case 'enter_surface':
            lastSurfaceOffset = session.enterSurface(String(step.surface), String(step.scope))
            break
          case 'user_scroll_surface':
            session.recordUserSurfaceScroll(
              String(step.surface),
              String(step.scope),
              Number(step.offset ?? 0),
            )
            break
          case 'assert_surface_offset':
            expect(session.currentSurfaceOffset(String(step.surface))).toBe(Number(step.expectedOffset))
            break
          case 'check_cause_gates':
            lastGates = scrollCauseGates(step.cause as ScrollCause)
            break
          default:
            throw new Error(`Unknown contract op: ${String(step.op)}`)
        }
      }

      const exp = tc.expect
      if ('mode' in exp) expect(session.currentChatMode).toBe(exp.mode as 'pinned_bottom' | 'anchored')
      if ('anchorId' in exp) expect(session.currentChatAnchor.anchorId).toBe(exp.anchorId as number)
      if ('offsetInItem' in exp) expect(session.currentChatAnchor.offsetInItem).toBe(exp.offsetInItem as number)
      if ('animated' in exp) expect(lastEnter?.animated).toBe(exp.animated as false)
      if ('generation' in exp) expect(session.currentGeneration).toBe(exp.generation as number)
      if ('shouldFollowOnInit' in exp) expect(lastEnter?.shouldFollowOnInit).toBe(exp.shouldFollowOnInit as false)
      if ('resolvedId' in exp) expect(lastResolved?.id).toBe(exp.resolvedId as number)
      if ('resolvedOffsetInItem' in exp) expect(lastResolved?.offsetInItem).toBe(exp.resolvedOffsetInItem as number)
      if ('action' in exp) expect(lastIncoming).toBe(exp.action as 'follow_tail' | 'none')
      if ('outboxShouldSnap' in exp) expect(lastOutboxSnap).toBe(exp.outboxShouldSnap as boolean)
      if ('staleJumpAccepted' in exp) {
        expect(armedJump).not.toBeNull()
        expect(session.isJumpValid(armedJump!)).toBe(exp.staleJumpAccepted as boolean)
      }
      if ('surfaceOffset' in exp) expect(lastSurfaceOffset).toBe(exp.surfaceOffset as number)
      if ('allowScrollbarReveal' in exp) expect(lastGates?.allowScrollbarReveal).toBe(exp.allowScrollbarReveal as boolean)
      if ('allowLoadOlder' in exp) expect(lastGates?.allowLoadOlder).toBe(exp.allowLoadOlder as boolean)
      if ('allowBannerCollapse' in exp) expect(lastGates?.allowBannerCollapse).toBe(exp.allowBannerCollapse as boolean)
    })
  }

  test('server key normalization and LRU eviction stay strictly bounded', () => {
    expect(normalizeScrollServerKey('  HTTPS://Alpha.Rooftop.GG/// ')).toBe('https://alpha.rooftop.gg')
    expect(chatScrollScope(false, 'https://Alpha.Rooftop.GG/', 'general')).toBe('room:https://alpha.rooftop.gg:general')
    expect(chatScrollScope(true, 'https://alpha.rooftop.gg', 'ada')).toBe('dm:ada')

    const m = new Map<string, { v: number; seq: number }>()
    for (let i = 1; i <= 5; i += 1) insertBoundedScrollLru(m, `k${i}`, { v: i, seq: i }, 3)
    expect([...m.keys()]).toEqual(['k3', 'k4', 'k5'])
  })
})
