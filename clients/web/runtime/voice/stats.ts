import type { Call, Voice } from './types'

/** The connection's own account of itself: round trip, loss, codecs, and the screens sent and seen. */
export const openStats = (call: Call) => {
  let lastLink = { lost: 0, received: 0 }
  // Megabits a second since the last time the same thing was asked: bytes counted by the connection, over its own clock.
  const rates = new Map<string, { bytes: number; at: number }>()

  const rate = (key: string, bytes: number, at: number): number => {
    const last = rates.get(key)
    rates.set(key, { bytes, at })
    return last && at > last.at && bytes >= last.bytes ? Math.round(((bytes - last.bytes) * 8) / ((at - last.at) * 1000) * 10) / 10 : 0
  }

  const link: Voice['link'] = async () => {
    type Report = {
      type: string
      kind?: string
      id?: string
      selectedCandidatePairId?: string
      currentRoundTripTime?: number
      roundTripTime?: number
      availableOutgoingBitrate?: number
      packetsLost?: number
      packetsReceived?: number
      jitter?: number
      fractionLost?: number
      codecId?: string
      mimeType?: string
    }
    const normCodec = (mime?: string): string | null => {
      if (!mime) return null
      const low = mime.toLowerCase()
      if (low.includes('opus')) return 'Opus'
      if (low.includes('av1') || low.includes('av01')) return 'AV1'
      if (low.includes('h264') || low.includes('avc')) return 'H.264'
      if (low.includes('vp9')) return 'VP9'
      if (low.includes('vp8')) return 'VP8'
      const short = mime.split('/').pop()?.trim() ?? ''
      return short || null
    }
    const reports: Report[] = []
    for (const publication of call.room?.localParticipant.trackPublications.values() ?? []) reports.push(...(((await publication.track?.sender?.getStats())?.values() ?? []) as Iterable<Report>))
    for (const who of call.room?.remoteParticipants.values() ?? []) for (const publication of who.trackPublications.values()) reports.push(...(((await publication.track?.receiver?.getStats())?.values() ?? []) as Iterable<Report>))
    const codecs = new Map<string, string>()
    for (const report of reports) if (report.type === 'codec' && report.id && report.mimeType) codecs.set(report.id, report.mimeType)
    const chosen = new Set(reports.filter((report) => report.type === 'transport').map((report) => report.selectedCandidatePairId))
    const activePairs = reports.filter((report) => report.type === 'candidate-pair' && chosen.has(report.id))
    const trips = activePairs.flatMap((report) => report.currentRoundTripTime ?? [])
    const outBitrates = activePairs.flatMap((report) => (typeof report.availableOutgoingBitrate === 'number' && report.availableOutgoingBitrate > 0 ? [report.availableOutgoingBitrate] : []))
    const totals = { lost: 0, received: 0 }
    let maxJitter = 0
    let audioCodec: string | null = null
    let videoCodec: string | null = null
    for (const report of reports) {
      if ((report.type === 'outbound-rtp' || report.type === 'inbound-rtp') && report.codecId) {
        const c = normCodec(codecs.get(report.codecId))
        if (report.kind === 'audio' && c && !audioCodec) audioCodec = c
        if (report.kind === 'video' && c && !videoCodec) videoCodec = c
      }
      if (report.type === 'inbound-rtp' && report.kind === 'audio') {
        totals.lost += report.packetsLost ?? 0
        totals.received += report.packetsReceived ?? 0
        if (typeof report.jitter === 'number' && Number.isFinite(report.jitter) && report.jitter > maxJitter) maxJitter = report.jitter
      }
    }
    const lost = Math.max(0, totals.lost - lastLink.lost), received = Math.max(0, totals.received - lastLink.received)
    lastLink = totals
    let lostPct: number | null = lost + received ? Math.round((1000 * lost) / (lost + received)) / 10 : null
    if (lostPct === null) {
      const rem = reports.find((r) => r.type === 'remote-inbound-rtp' && r.kind === 'audio')
      if (rem && typeof rem.fractionLost === 'number' && Number.isFinite(rem.fractionLost)) {
        lostPct = Math.round(Math.max(0, rem.fractionLost) * 1000) / 10
      }
      if (rem && typeof rem.jitter === 'number' && Number.isFinite(rem.jitter) && rem.jitter > maxJitter) {
        maxJitter = rem.jitter
      }
    }
    return {
      ms: trips.length ? Math.round(Math.max(...trips) * 1000) : null,
      lost: lostPct,
      jitterMs: maxJitter > 0 ? Math.round(maxJitter * 10000) / 10 : null,
      audioCodec,
      videoCodec,
      uploadKbps: outBitrates.length ? Math.round(Math.max(...outBitrates) / 1000) : null,
    }
  }

  const stats: Voice['stats'] = async () => {
    type Report = { type: string; kind?: string; packetsReceived?: number; totalAudioEnergy?: number; framesDecoded?: number; packetsSent?: number; id?: string; selectedCandidatePairId?: string; remoteCandidateId?: string; address?: string; ip?: string; port?: number }
    const out: Awaited<ReturnType<Voice['stats']>> = {}
    let sent = 0
    for (const publication of call.room?.localParticipant.trackPublications.values() ?? []) {
      for (const report of ((await publication.track?.sender?.getStats())?.values() ?? []) as Iterable<Report>) if (report.type === 'outbound-rtp') sent += report.packetsSent ?? 0
    }
    for (const who of call.room?.remoteParticipants.values() ?? []) {
      const totals = { audio: 0, video: 0, sound: 0, energy: 0, frames: 0, sent, state: call.room?.state as string, via: '' }
      for (const publication of who.trackPublications.values()) {
        const reports = [...(((await publication.track?.receiver?.getStats())?.values() ?? []) as Iterable<Report>)]
        for (const report of reports) if (report.type === 'inbound-rtp' && (report.kind === 'audio' || report.kind === 'video')) totals[report.kind] += report.packetsReceived ?? 0
        // What really comes out, once decrypted and decoded: with wrong keys the packets come in and these stay still.
        for (const report of reports) if (report.type === 'inbound-rtp') { totals.energy += report.totalAudioEnergy ?? 0; totals.frames += report.framesDecoded ?? 0 }
        // The sound of their screen, apart: it comes only to those watching.
        if (publication.source === call.kit?.Track.Source.ScreenShareAudio) for (const report of reports) if (report.type === 'inbound-rtp') totals.sound += report.packetsReceived ?? 0
        // Where it comes from: the far end of the path in use.
        const pair = reports.find((report) => report.type === 'candidate-pair' && reports.some((transport) => transport.type === 'transport' && transport.selectedCandidatePairId === report.id))
        const far = reports.find((report) => report.type === 'remote-candidate' && report.id === pair?.remoteCandidateId)
        if (far) totals.via = `${far.address ?? far.ip ?? ''}:${far.port ?? ''}`
      }
      out[who.identity] = totals
    }
    return out
  }

  const screenSent: Voice['screenSent'] = async () => {
    const publication = [...call.room?.localParticipant.trackPublications.values() ?? []].find((one) => one.source === call.kit?.Track.Source.ScreenShare)
    const sender = publication?.track?.sender
    if (!sender) return null
    type Report = { type: string; kind?: string; id?: string; codecId?: string; mimeType?: string; framesPerSecond?: number; frameWidth?: number; frameHeight?: number; qualityLimitationReason?: string; encoderImplementation?: string; bytesSent?: number; timestamp: number }
    const reports = [...((await sender.getStats()).values() as Iterable<Report>)]
    // One report per size sent: the whole one is the highest.
    const outs = reports.filter((report) => report.type === 'outbound-rtp' && report.kind === 'video')
    const out = outs.sort((a, b) => (b.frameHeight ?? 0) - (a.frameHeight ?? 0))[0]
    const parameters = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string }
    const bytes = outs.reduce((sum, one) => sum + (one.bytesSent ?? 0), 0)
    return {
      codec: reports.find((report) => report.type === 'codec' && report.id === out?.codecId)?.mimeType ?? '',
      fps: out?.framesPerSecond ?? 0, width: out?.frameWidth ?? 0, height: out?.frameHeight ?? 0,
      keeps: parameters.degradationPreference ?? '', most: Math.max(0, ...parameters.encodings.map((one) => one.maxFramerate ?? 0)),
      maxBitrate: Math.max(0, ...parameters.encodings.map((one) => one.maxBitrate ?? 0)),
      sizes: parameters.encodings.length === 1 && (parameters.encodings[0] as { scalabilityMode?: string } | undefined)?.scalabilityMode?.startsWith('L3')
        ? [4, 2, 1]
        : parameters.encodings.map((one) => one.scaleResolutionDownBy ?? 1),
      captured: reports.find((report) => report.type === 'media-source' && report.kind === 'video')?.framesPerSecond ?? 0,
      limit: out?.qualityLimitationReason ?? '', encoder: out?.encoderImplementation ?? '',
      mbps: rate('sent', bytes, out?.timestamp ?? 0),
    }
  }

  const screenSeen: Voice['screenSeen'] = async (id) => {
    const publication = call.watching.screenOf(id)
    const receiver = publication?.track?.receiver
    if (!receiver) return null
    type Report = { type: string; kind?: string; id?: string; codecId?: string; mimeType?: string; framesPerSecond?: number; frameWidth?: number; frameHeight?: number; bytesReceived?: number; freezeCount?: number; timestamp: number }
    const reports = [...((await receiver.getStats()).values() as Iterable<Report>)]
    const into = reports.find((report) => report.type === 'inbound-rtp' && report.kind === 'video')
    if (!into) return null
    return {
      width: into.frameWidth ?? 0, height: into.frameHeight ?? 0, fps: Math.round(into.framesPerSecond ?? 0),
      mbps: rate(`seen ${id}`, into.bytesReceived ?? 0, into.timestamp),
      codec: reports.find((report) => report.type === 'codec' && report.id === into.codecId)?.mimeType ?? '',
      freezes: into.freezeCount ?? 0,
    }
  }

  return { link, stats, screenSent, screenSeen }
}
