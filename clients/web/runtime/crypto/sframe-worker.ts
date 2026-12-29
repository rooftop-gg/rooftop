// Dedicated Vite worker entry so the SFrame Encoded Transform worker bundles as `sframe-worker-*.js`
// (distinct from the main `livekit-client-*.js` library chunk tracked by network resilience tests).
import 'livekit-client/e2ee-worker'
import { safeWorkerPostMessage, wrapSFrameWorkerOnMessage } from './sframe-key-wire'

if (typeof self !== 'undefined') {
  if (typeof self.postMessage === 'function') {
    const rawPost = self.postMessage.bind(self) as (message: unknown, transfer?: unknown[]) => void
    self.postMessage = safeWorkerPostMessage(rawPost) as typeof self.postMessage
  }
  if (typeof self.onmessage === 'function') {
    self.onmessage = wrapSFrameWorkerOnMessage(self.onmessage.bind(self), undefined, (err) => {
      if (typeof self.postMessage === 'function') {
        self.postMessage({
          kind: 'error',
          data: { error: err instanceof Error ? err : new Error(String(err)) },
        })
      }
    })
  }
}
