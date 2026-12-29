import { later } from '../later'

type Kit = typeof import('livekit-client')
let kit: Promise<Kit> | null = null

/** The media library, a part of the app of its own: asked ahead of a call, and again each time it is missing. */
export const loadKit = (): Promise<Kit> => kit ??= later(() => import('livekit-client')).catch((error) => { kit = null; throw error })
