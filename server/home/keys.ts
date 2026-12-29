/** Small things several files of home need. */
import { SUPPORT_BOT_NAME } from '../../shared/home'

export const PRESENCE_SNAPSHOT_KEY = 'presence_grace_snapshot'
export const PRESENCE_SNAPSHOT_MAX = 10_000
export const CALL_SNAPSHOT_KEY = 'call_grace_snapshot'
export const DAY = 24 * 3600 * 1000
export const pair = (one: string, other: string): [string, string] => (one < other ? [one, other] : [other, one])
export const key = (name: string): string => name.trim().toLowerCase()
export const SUPPORT_NAME_KEY = key(SUPPORT_BOT_NAME)
export const isSupportName = (name: string): boolean => key(name) === SUPPORT_NAME_KEY

/** An account that has not opened the app since friends exist: known by its pseudo until it does. */
export const standIn = (name: string): string => `pseudo:${key(name)}`
