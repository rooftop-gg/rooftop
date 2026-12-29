import { describe, expect, test } from 'bun:test'
import { isSameLiveMediaRoom } from './media'
import { shouldAutoJoinCreatedVoiceRoom, shouldLeaveVoiceOnChannels } from './room-lifecycle'

describe('voice room lifecycle across multi-server channel broadcasts', () => {
  test('creating a channel on another server while in voice elsewhere never disconnects voice', () => {
    expect(
      shouldLeaveVoiceOnChannels({
        voiceChannel: 'hub-lobby',
        voiceCall: null,
        voiceAway: true,
        fromVoiceNet: false,
        channels: [
          { id: 'own-general', kind: 'text' },
          { id: 'own-new-room', kind: 'voice' },
        ],
      }),
    ).toBe(false)
  })

  test('deleting the active voice room on the same viewed server leaves voice', () => {
    expect(
      shouldLeaveVoiceOnChannels({
        voiceChannel: 'room-1',
        voiceCall: null,
        voiceAway: false,
        fromVoiceNet: false,
        channels: [{ id: 'room-2', kind: 'voice' }],
      }),
    ).toBe(true)
  })

  test('deleting the active voice room on the background voice server (voiceNet) leaves voice', () => {
    expect(
      shouldLeaveVoiceOnChannels({
        voiceChannel: 'hub-room-1',
        voiceCall: null,
        voiceAway: true,
        fromVoiceNet: true,
        channels: [{ id: 'hub-lobby', kind: 'voice' }],
      }),
    ).toBe(true)
  })

  test('keeping the active voice room present in channels never disconnects', () => {
    expect(
      shouldLeaveVoiceOnChannels({
        voiceChannel: 'room-1',
        voiceCall: null,
        voiceAway: false,
        fromVoiceNet: false,
        channels: [
          { id: 'room-1', kind: 'voice' },
          { id: 'room-2', kind: 'voice' },
        ],
      }),
    ).toBe(false)
  })

  test('DM calls are never disconnected by server channel updates', () => {
    expect(
      shouldLeaveVoiceOnChannels({
        voiceChannel: 'room-1',
        voiceCall: 'dm-alice',
        voiceAway: false,
        fromVoiceNet: false,
        channels: [],
      }),
    ).toBe(false)
  })

  test('auto-join on created voice room only happens when not already in a voice call', () => {
    expect(shouldAutoJoinCreatedVoiceRoom({ voiceChannel: null, voiceCall: null })).toBe(true)
    expect(shouldAutoJoinCreatedVoiceRoom({ voiceChannel: 'hub-lobby', voiceCall: null })).toBe(false)
    expect(shouldAutoJoinCreatedVoiceRoom({ voiceChannel: null, voiceCall: 'dm-bob' })).toBe(false)
  })
})

describe('isSameLiveMediaRoom across regional SFU switches', () => {
  test('keeps the existing LiveKit room when room name and media URL both match', () => {
    expect(isSameLiveMediaRoom({
      roomState: 'connected',
      roomName: 'hub.abc123',
      roomTarget: 'abc123',
      roomUrl: 'wss://lk-eu.example.com',
      target: 'abc123',
      expectedRoom: 'hub.abc123',
      nextUrl: 'wss://lk-eu.example.com',
    })).toBe(true)
  })

  test('forces reconnect when the same room switches to a different regional SFU URL', () => {
    expect(isSameLiveMediaRoom({
      roomState: 'connected',
      roomName: 'hub.abc123',
      roomTarget: 'abc123',
      roomUrl: 'wss://lk-eu.example.com',
      target: 'abc123',
      expectedRoom: 'hub.abc123',
      nextUrl: 'wss://lk-sg.example.com',
    })).toBe(false)
  })
})
