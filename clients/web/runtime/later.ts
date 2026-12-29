/**
 * A part of the app that comes after the first screen: `later(() => import('./part'))`. Lost once, Chromium and Safari
 * answer the same failure for good without asking the network again: it is asked at another address, read in the import.
 * One import for each call: only the first address is read.
 */
export async function later<T>(load: () => Promise<T>): Promise<T> {
  try { return await load() } catch (error) {
    const file = /["'`](\.\/[^"'`]+\.js)["'`]/.exec(String(load))?.[1]
    if (!file) throw error
    return import(/* @vite-ignore */ `${new URL(file, import.meta.url).href}?again=${Date.now()}`) as Promise<T>
  }
}
