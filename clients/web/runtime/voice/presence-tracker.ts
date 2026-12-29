/** Pure diff tracker for voice room/call presence that suppresses false leave/join chimes across WS reconnects. */
export interface VoicePresencePeer {
  id: string
  name: string
  photo?: string
}

export interface VoicePresenceDiff {
  joined: VoicePresencePeer[]
  left: VoicePresencePeer[]
}

export class VoicePresenceTracker {
  private scope = ''
  private peers = new Map<string, { name: string; photo?: string }>()
  private wasOffline = false
  private quiet: { scope: string; peers: Set<string>; until: number } | null = null

  markOffline(): void {
    if (this.scope) this.wasOffline = true
  }

  update(
    scope: string,
    current: Map<string, { name: string; photo?: string }>,
    now = Date.now(),
    quietMs = 5000,
  ): VoicePresenceDiff {
    if (!scope) {
      this.scope = ''
      this.peers = new Map()
      this.wasOffline = false
      this.quiet = null
      return { joined: [], left: [] }
    }
    if (scope !== this.scope) {
      this.scope = scope
      this.peers = new Map(current)
      this.wasOffline = false
      this.quiet = null
      return { joined: [], left: [] }
    }
    if (this.wasOffline) {
      this.wasOffline = false
      const prior = new Set(this.peers.keys())
      for (const id of current.keys()) prior.delete(id)
      this.quiet = prior.size > 0 ? { scope, peers: prior, until: now + quietMs } : null
      this.peers = new Map(current)
      return { joined: [], left: [] }
    }

    const activeQuiet = this.quiet && this.quiet.scope === scope && now < this.quiet.until ? this.quiet : null
    if (!activeQuiet) this.quiet = null

    const joined: VoicePresencePeer[] = []
    const left: VoicePresencePeer[] = []
    for (const [id, info] of current) {
      if (!this.peers.has(id)) {
        if (activeQuiet?.peers.delete(id)) continue
        joined.push({ id, ...info })
      }
    }
    for (const [id, info] of this.peers) {
      if (!current.has(id)) left.push({ id, ...info })
    }
    if (activeQuiet && activeQuiet.peers.size === 0) this.quiet = null
    this.peers = new Map(current)
    return { joined, left }
  }
}
