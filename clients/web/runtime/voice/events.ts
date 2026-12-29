import type { Voice, VoiceTelemetryEvent } from './types'

/** Who wants to know: something changed, something to count, something went wrong. */
export const openEvents = () => {
  const handlers = new Set<() => void>()
  const changed = (): void => { for (const handler of handlers) handler() }
  const telemetryHandlers = new Set<(event: VoiceTelemetryEvent) => void>()
  const emitTelemetry = (event: VoiceTelemetryEvent['event'], detail = ''): void => {
    for (const handler of telemetryHandlers) {
      try { handler({ event, detail }) } catch { /* telemetry must never break voice */ }
    }
  }
  const errorHandlers = new Set<(where: 'voice_web' | 'stream_web', error: unknown) => void>()
  const emitError = (where: 'voice_web' | 'stream_web', error: unknown): void => {
    for (const handler of errorHandlers) {
      try { handler(where, error) } catch { /* error reporting must never break voice */ }
    }
  }
  const reportDeviceOpenError = (kind: 'mic' | 'cam', error: unknown): void => {
    const name = (error as { name?: string })?.name ?? ''
    const msg = error instanceof Error ? error.message : String(error)
    if (/^(?:NotAllowedError|PermissionDeniedError|SecurityError|NotFoundError|DevicesNotFoundError)$/.test(name)) return
    emitError('voice_web', new Error(`${kind}_open(${name}): ${msg}`))
  }
  const onTelemetry: Voice['onTelemetry'] = (handler) => {
    telemetryHandlers.add(handler)
    return () => telemetryHandlers.delete(handler)
  }
  const onError: Voice['onError'] = (handler) => {
    errorHandlers.add(handler)
    return () => errorHandlers.delete(handler)
  }
  const onChange: Voice['onChange'] = (handler) => {
    handlers.add(handler)
    return () => handlers.delete(handler)
  }

  return { changed, emitTelemetry, emitError, reportDeviceOpenError, onChange, onTelemetry, onError }
}
