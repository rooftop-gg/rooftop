/** Sending several files: a few at a time, and one refused file never costs the others. */

/** The server refused the file itself: sending it again would change nothing. */
export const refusedForGood = (error: unknown): boolean => {
  const status = (error as { status?: number } | null)?.status
  return status === 413 || status === 415 || status === 422
}
/** The server has too many files in hand right now, which passes in a moment (its antivirus being away says 503 too). */
const isBusy = (error: unknown): boolean =>
  (error as { status?: number } | null)?.status === 503 && /busy/.test((error as Error).message ?? '')

export type Uploaded = { id: string } | { error: unknown }

/** Uploads every item, two at a time, waiting its turn when the server is busy. After a failure that is not about the file, nothing more starts. */
export async function uploadInLanes<T>(items: T[], upload: (item: T, index: number) => Promise<string>, waits = [1000, 2500, 5000]): Promise<Uploaded[]> {
  const out: Uploaded[] = items.map(() => ({ error: new Error('not sent') }))
  let next = 0
  let stopped = false
  const lane = async (): Promise<void> => {
    while (!stopped && next < items.length) {
      const index = next
      next += 1
      for (let tries = 0; ; tries += 1) {
        try {
          out[index] = { id: await upload(items[index]!, index) }
          break
        } catch (error) {
          const wait = waits[tries]
          if (isBusy(error) && wait !== undefined) { await new Promise((done) => setTimeout(done, wait)); continue }
          out[index] = { error }
          if (!refusedForGood(error)) stopped = true
          break
        }
      }
    }
  }
  await Promise.all([lane(), lane()])
  return out
}
