import type { Permission } from './rights'
import type { Office } from './types'

/** What changed, and the right it takes to be told. */
const TOPICS = { work: 'feedback.manage', people: 'feedback.manage', builds: 'users.view' } as const satisfies Record<string, Permission>
export type Topic = keyof typeof TOPICS

interface Viewer { account: string; name: string; request: Request; say: (event: string, data: unknown) => void; end: () => void }
const MOST = 200
const MOST_EACH = 12
const BEAT = 25_000
const GATHER = 120

/** The open admin pages: told at once when something changes, and who else is here. Only the subject travels, never what is in it. */
export const openStream = (office: Office) => {
  const viewers = new Set<Viewer>()
  const waiting = new Set<Topic>()
  let soon: ReturnType<typeof setTimeout> | null = null
  const may = (account: string, right: Permission): boolean => office.team.hasPermission(account, right)

  const here = () => [...new Map([...viewers].map((v) => [v.account, { account: v.account, name: v.name }])).values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  const tellHere = (): void => { const names = here(); for (const v of viewers) v.say('here', names) }

  function changed(...topics: Topic[]): void {
    if (!viewers.size) return
    for (const t of topics) waiting.add(t)
    soon ??= setTimeout(() => {
      soon = null
      const all = [...waiting]
      waiting.clear()
      for (const v of viewers) {
        const theirs = all.filter((t) => may(v.account, TOPICS[t]))
        if (theirs.length) v.say('change', theirs)
      }
    }, GATHER)
  }

  /** Whoever signed out or lost their right is cut at the next beat. */
  async function beat(): Promise<void> {
    for (const v of [...viewers]) {
      const who = await office.door.authenticate(v.request, '/api/admin/stream')
      if (!may(v.account, 'users.view') || !who || !('account' in who) || who.account !== v.account) v.end()
      else v.say('beat', 0)
    }
  }
  const timer = setInterval(() => { beat().catch((e: unknown) => console.error('Admin pages were not told:', e)) }, BEAT)
  timer.unref()

  function watch(request: Request, account: string): Response | null {
    if (viewers.size >= MOST || [...viewers].filter((v) => v.account === account).length >= MOST_EACH) return null
    const text = new TextEncoder()
    // Read once: when the server stops, the names are closed before the pages are cut.
    const name = office.hooks.nameOf(account) || account
    let viewer: Viewer
    const gone = (): void => { if (viewers.delete(viewer)) tellHere() }
    const body = new ReadableStream<Uint8Array>({
      start(out) {
        viewer = {
          account, name, request: new Request(request.url, { headers: request.headers }),
          say: (event, data) => { try { out.enqueue(text.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) } catch { gone() } },
          end: () => { gone(); try { out.close() } catch { /* already closed */ } },
        }
        viewers.add(viewer)
        request.signal.addEventListener('abort', gone)
        tellHere()
      },
      cancel: () => gone(),
    })
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
    })
  }

  /** The server stops: nobody is told who is left, the names are closed by then. */
  function stop(): void {
    clearInterval(timer)
    if (soon) clearTimeout(soon)
    const last = [...viewers]
    viewers.clear()
    for (const v of last) v.end()
  }

  return { changed, watch, beat, stop }
}
