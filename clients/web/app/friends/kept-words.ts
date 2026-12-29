/** A few words about each friend, kept on this device only, never sent anywhere (a nickname, a private note).
 * Read one with Object.hasOwn: a friend's id is never a key of Object.prototype. */
export function keptWords(key: string, max: number): { all: () => Record<string, string>; set: (id: string, value: string) => void } {
  const readAll = (): Record<string, string> => {
    try {
      const raw = globalThis.localStorage?.getItem(key)
      if (!raw) return {}
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v
      }
      return out
    } catch {
      return {}
    }
  }
  return {
    all: readAll,
    set: (id, value) => {
      const clean = value.trim().slice(0, max)
      const map = readAll()
      if (clean) map[id] = clean
      else delete map[id]
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(map))
      } catch { /* storage unavailable: what was typed is not kept */ }
    },
  }
}
