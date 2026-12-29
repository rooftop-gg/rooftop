import { expect, test } from 'bun:test'
import { openMute } from './mute'
import { openSending } from './sending'
import type { Call } from './types'

function setup(ios = false) {
  const track = { enabled: true }
  const call = {
    on: true, ios, gateOpen: true, mic: { getAudioTracks: () => [track] }, e2ee: {},
    settings: { mode: 'voice', pushToMute: true, pttReleaseMs: 2000 },
    changed() {}, probe: { cancelMicProbe() {} }, seat: { announce() {} },
    muteDeafenGen: 0, muted: false, pttHeld: false, ptmHeld: false,
  } as unknown as Call
  call.mute = openMute(call)
  call.sending = openSending(call)
  return { track, call, hold: call.mute.ptt }
}

for (const ios of [true, false]) {
  test('push-to-mute immediately gates the microphone without changing manual mute, iOS=' + ios, () => {
    const { call, track, hold } = setup(ios)
    hold(true)
    expect(track.enabled).toBe(false)
    expect(call.muted).toBe(false)
    call.sending.applyTransmit()
    expect(track.enabled).toBe(false)
    hold(false)
    expect(track.enabled).toBe(true)
    hold(true)
    call.mute.mute(true)
    hold(false)
    expect(track.enabled).toBe(false)
    expect(call.muted).toBe(true)
  })
}
test('push-to-mute never opens the mic past other gates', () => {
  const { call, track, hold } = setup()
  for (const key of ['deafened', 'serverDeafened', 'e2eeGatePending', 'muted'] as const) {
    hold(true)
    call[key] = true
    hold(false)
    expect(track.enabled).toBe(false)
    call[key] = false
  }
  call.gateOpen = false
  hold(true)
  hold(false)
  expect(track.enabled).toBe(false)
})
test('holding the binding is opt-in in open mic mode and still talks in PTT mode', () => {
  const { call, track, hold } = setup()
  call.settings.pushToMute = false
  hold(true)
  expect(track.enabled).toBe(true)
  hold(false)
  call.settings.pushToMute = true
  call.settings.mode = 'ptt'
  call.settings.pttReleaseMs = 0
  hold(true)
  expect(track.enabled).toBe(true)
  hold(false)
  expect(track.enabled).toBe(false)
})
