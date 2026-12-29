import type { Call, Voice } from './types'

/** What the app says to everyone in the call, and hears from them: sounds of the soundbox, notices. */
export const openSignals = (call: Call) => {
  const { soundHandlers, signalHandlers, peerJoinHandlers } = call

  const sendSound: Voice['sendSound'] = (payload) => {
    if (!call.room || call.room.state !== 'connected') return false
    void call.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(payload)), { reliable: true, topic: 'sound' }).catch(() => undefined)
    return true
  }

  const onSound: Voice['onSound'] = (handler) => { soundHandlers.add(handler) }

  const sendSignal: Voice['sendSignal'] = (topic, payload) => {
    if (!call.room || call.room.state !== 'connected') return false
    void call.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(payload)), { reliable: true, topic }).catch(() => undefined)
    return true
  }

  const onSignal: Voice['onSignal'] = (topic, handler) => {
    let set = signalHandlers.get(topic)
    if (!set) { set = new Set(); signalHandlers.set(topic, set) }
    set.add(handler)
    return () => { set?.delete(handler) }
  }

  const onPeerJoined: Voice['onPeerJoined'] = (handler) => {
    peerJoinHandlers.add(handler)
    return () => { peerJoinHandlers.delete(handler) }
  }

  return { sendSound, onSound, sendSignal, onSignal, onPeerJoined }
}
