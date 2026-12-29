/** Safe fullscreen helpers across browsers, including iOS Safari / WKWebView where `document.exitFullscreen` is undefined. */
export type FullscreenDocument = {
  fullscreenElement?: Element | null
  webkitFullscreenElement?: Element | null
  exitFullscreen?: () => Promise<void> | void
  webkitExitFullscreen?: () => Promise<void> | void
}

export function currentFullscreenElement(
  doc: FullscreenDocument | undefined = typeof document !== 'undefined' ? (document as FullscreenDocument) : undefined,
): Element | null {
  return doc?.fullscreenElement ?? doc?.webkitFullscreenElement ?? null
}

export function exitDocumentFullscreen(
  doc: FullscreenDocument | undefined = typeof document !== 'undefined' ? (document as FullscreenDocument) : undefined,
): Promise<void> {
  if (!doc || !currentFullscreenElement(doc)) return Promise.resolve()
  try {
    if (typeof doc.exitFullscreen === 'function') {
      return Promise.resolve(doc.exitFullscreen()).catch(() => undefined)
    }
    if (typeof doc.webkitExitFullscreen === 'function') {
      return Promise.resolve(doc.webkitExitFullscreen()).catch(() => undefined)
    }
  } catch { /* ignore unsupported or already-exited fullscreen */ }
  return Promise.resolve()
}
