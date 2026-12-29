/** What this browser keeps between two calls. */

export const DEVICES_KEY = 'rooftop.devices'
export const SETTINGS_KEY = 'rooftop.voiceSettings'
export const LISTEN_KEY = 'rooftop.voiceListen'

/** The upload last measured on a call, in kb/s: the « Recommandé » of the next share before the call says again. */
export const UPLOAD_KEY = 'rooftop.uploadKbps'

export const stored = <T extends object>(key: string, base: T): T => {
  try { return { ...base, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<T>) } } catch { return base }
}

export const keep = (key: string, value: unknown): void => { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* this tab only */ } }
