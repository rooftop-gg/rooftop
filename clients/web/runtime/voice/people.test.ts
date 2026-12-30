import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { RemoteParticipant, RemoteTrack, RemoteTrackPublication } from 'livekit-client'
import { openPeople } from './people'
import type { Call, Peer } from './types'

/** A video, as far as a call touches one. */
class Video {
  srcObject: unknown = null
  inPage = true
  addEventListener(): void {}
  play(): Promise<void> { return Promise.resolve() }
  remove(): void { this.inPage = false }
}
const before = { document: globalThis.document, HTMLVideoElement: globalThis.HTMLVideoElement }
beforeAll(() => { Object.assign(globalThis, { document: { createElement: () => new Video() }, HTMLVideoElement: Video }) })
afterAll(() => { Object.assign(globalThis, before) })

/** Keeps the videos it plays in until it is detached, as LiveKit does, even once another track took one over. */
const track = () => {
  const on = new Set<Video>()
  const one = { kind: 'video', attach: (video: Video) => { on.add(video); video.srcObject = one }, detach: () => { const all = [...on]; on.clear(); return all } }
  return one as unknown as RemoteTrack
}
const share = { source: 'screen_share' } as unknown as RemoteTrackPublication
const ana = { identity: 'ana', name: 'Ana' } as unknown as RemoteParticipant
const open = () => {
  const peers = new Map<string, Peer>()
  const call = {
    peers, livePeers: new Map(), viewers: new Map(), changed: () => {}, line: { me: 'bob' }, hearing: { dropBoost: () => {} },
    kit: { Track: { Kind: { Audio: 'audio' }, Source: { ScreenShare: 'screen_share', ScreenShareAudio: 'screen_share_audio', Camera: 'camera' } } },
    watching: { views: new Map(), ranks: new Map(), askView: () => {}, askCam: () => {} },
  } as unknown as Call
  const people = openPeople(call)
  const screen = () => peers.get('ana')?.screen as unknown as Video | null
  return { people, screen }
}

test('a screen asked again keeps its video, whichever of the old and the new comes first', () => {
  for (const newFirst of [false, true]) {
    const { people, screen } = open(), old = track(), next = track()
    people.arrived(old, share, ana)
    const video = screen()!
    people.holdScreen('ana')
    if (newFirst) people.arrived(next, share, ana)
    people.left(old, share, ana)
    if (!newFirst) people.arrived(next, share, ana)
    expect(screen()).toBe(video)
    expect([video.inPage, video.srcObject === next]).toEqual([true, true])
    // It ends for good: nothing stays behind.
    people.left(next, share, ana)
    expect([screen(), video.inPage, video.srcObject]).toEqual([null, false, null])
  }
})

test('a new share that arrives before the old one leaves stays, in its own video', () => {
  const { people, screen } = open(), old = track(), next = track()
  people.arrived(old, share, ana)
  const first = screen()!
  people.arrived(next, share, ana)
  const second = screen()!
  people.left(old, share, ana)
  expect(screen()).toBe(second)
  expect([first.inPage, second.inPage, second.srcObject === next]).toEqual([false, true, true])
})
