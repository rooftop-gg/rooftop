// What an older phone lacks and the page uses. Imported first, so it is in place before anything else runs.
// - at() on arrays, strings and typed arrays: Chrome 92, Safari 15.4. Without it the settings page failed on a Play
//   review device (0.9.6, "n.at is not a function").
// - Object.hasOwn: Chrome 93, Safari 15.4, inside the voice library, which then could not join a call.
// - AbortSignal.timeout: Chrome 103, Safari 16. Every call of the bridge and every server's info ask for one, so without
//   it the account and the server list stopped at their first request.
// tests/web.mjs runs its phone without all three.
function at(this: ArrayLike<unknown>, index: number) {
  const i = Math.trunc(index) || 0
  return this[i < 0 ? this.length + i : i]
}
for (const kind of [Array, String, Object.getPrototypeOf(Int8Array)] as { prototype: { at?: unknown } }[]) {
  if (!kind.prototype.at) Object.defineProperty(kind.prototype, 'at', { configurable: true, writable: true, value: at })
}
if (!Object.hasOwn) {
  Object.defineProperty(Object, 'hasOwn', { configurable: true, writable: true, value: (o: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(o, key) })
}
if (!AbortSignal.timeout) {
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true, writable: true,
    value(ms: number) {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms)
      return controller.signal
    },
  })
}
