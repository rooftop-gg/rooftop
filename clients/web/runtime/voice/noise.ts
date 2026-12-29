import { ensureVoiceCryptoWasm } from '../crypto/voice-mls'
import { later } from '../later'
import { loadKit } from './kit'
import type { Call } from './types'

type DfnBundle = [
  typeof import('@workadventure/noise-suppression/deepfilternet'),
  { default: string },
  { default: string },
  { default: string },
]

let dfnBundlePromise: Promise<DfnBundle> | null = null

export const loadDfnBundle = (): Promise<DfnBundle> => {
  dfnBundlePromise ??= Promise.all([
    later(() => import('@workadventure/noise-suppression/deepfilternet')),
    // Served by the app itself, never fetched from elsewhere: the package's own files, by path.
    later(() => import('../../../../node_modules/@workadventure/noise-suppression/dist/assets/deepfilternet-worklet-processor.js?url')),
    later(() => import('../../../../node_modules/@workadventure/noise-suppression/dist/assets/deepfilternet/df_bg.wasm?url')),
    later(() => import('../../../../node_modules/@workadventure/noise-suppression/dist/assets/deepfilternet/DeepFilterNet3_onnx.tar.gz?url')),
  ]).catch((err) => { dfnBundlePromise = null; throw err })
  return dfnBundlePromise
}

// Pre-warm livekit-client and the call encryption (all platforms; its file is gone once the next release is out) and DeepFilterNet3 (desktop only) on idle so first voice join is instant.
// Only once someone is in: 11 MB of AI suppression are for who may call, not for a page only looked at (a sign-in screen).
export const warmUp = (call: Pick<Call, 'kit' | 'phone' | 'settings' | 'net'>): void => {
  const warm = (): void => {
    if (!call.kit) void loadKit().then((m) => { call.kit ??= m }).catch(() => undefined)
    void ensureVoiceCryptoWasm().catch(() => undefined)
    if (!call.phone && call.settings.noise === 'ai') {
      void loadDfnBundle().then(([, worklet, wasm, model]) => {
        for (const url of [worklet.default, wasm.default, model.default]) void fetch(url, { cache: 'force-cache' }).catch(() => undefined)
      }).catch(() => undefined)
    }
  }
  const whenIdle = (): void => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(warm, { timeout: 2500 })
    else setTimeout(warm, 1200)
  }
  if (call.net.status === 'online') { whenIdle(); return }
  const stop = call.net.onStatus((status) => {
    if (status !== 'online') return
    stop()
    whenIdle()
  })
}
