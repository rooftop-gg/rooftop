import type { Call, RecordingSources, Voice } from './types'

/** What a recording of the call takes from it. */
export const openRecording = (call: Call) => {
  const { peers, settings, listen } = call
  let lastRecordingPull = -10_000

  const isRecordingVideo = (): boolean => performance.now() - lastRecordingPull < 2500

  const recordingSources: Voice['recordingSources'] = () => {
    const wasRecording = isRecordingVideo()
    lastRecordingPull = performance.now()
    if (!wasRecording && document.hidden) call.watching.syncAllRemoteVideo()
    const remoteAudio: RecordingSources['remoteAudio'] = []
    for (const peer of peers.values()) {
      const mine = listen[peer.id]
      if (peer.voice?.mediaStreamTrack) {
        remoteAudio.push({
          id: peer.id,
          track: peer.voice.mediaStreamTrack,
          gain: Math.max(0, Math.min(2, (mine?.volume ?? 1) * settings.volume)),
          muted: !!mine?.muted || call.mute.isDeaf(),
          kind: 'voice',
        })
      }
      if (peer.screenAudioTrack?.mediaStreamTrack && call.watched.has(peer.id)) {
        remoteAudio.push({
          id: `${peer.id}:screen`,
          track: peer.screenAudioTrack.mediaStreamTrack,
          gain: Math.max(0, Math.min(2, (mine?.screenVolume ?? 1) * settings.volume)),
          muted: !!mine?.screenMuted || call.deafened,
          kind: 'screen',
        })
      }
    }
    return {
      localMic: call.mic?.getAudioTracks()[0] ?? null,
      localScreenAudio: call.display?.getAudioTracks()[0] ?? null,
      remoteAudio,
      screens: call.people.shown('screen', call.localVideo),
      cams: call.people.shown('cam', call.cameraVideo),
      speaking: (id: string) => (id === call.line.me ? call.speaking : peers.get(id)?.speaking ?? false),
    }
  }

  return { isRecordingVideo, recordingSources }
}
