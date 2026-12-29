import { avatarPresetSlotOf, presetAvatarIndex } from '../../shared/profiles'
import type { KnownAccount, Office } from './types'

const FRESH = 60_000
const DAY = 86_400_000
const AGAIN = 10 * 60_000
const MOST_BYTES = 512 * 1024
interface Picture { type: string; bytes: ArrayBuffer }
const CACHED = { 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' }

/** Everyone's picture, wherever the back office names them: the one the app shows, or theirs on GitHub. */
export const openFaces = (office: Office) => {
  const { hooks } = office
  let known: { at: number; people: Map<string, KnownAccount> } | null = null
  function people(): Map<string, KnownAccount> {
    if (!known || Date.now() - known.at > FRESH) known = { at: Date.now(), people: new Map(hooks.listAccounts().map((a) => [a.account, a])) }
    return known.people
  }

  /** The portrait the app gives to whoever chose none. */
  const defaultAssetPrefix = (hooks.appHref || '/app/').replace(/\/$/, '')
  const assetPrefixFor = (request: Request): string => {
    if (hooks.extensionHost) {
      try {
        if (new URL(request.url).hostname.toLowerCase() === hooks.extensionHost) return ''
      } catch { /* ignore malformed url */ }
    }
    return defaultAssetPrefix
  }
  const portrait = (slot: number, request: Request): Response =>
    new Response(null, { status: 302, headers: { ...CACHED, location: `${assetPrefixFor(request)}/assets/avatars/${slot}.webp` } })
  async function faceOf(who: KnownAccount | undefined, name: string, request: Request): Promise<Response> {
    const preset = presetAvatarIndex(who?.avatar)
    if (preset !== null) return portrait(preset, request)
    const own = who?.avatar && /^[a-f0-9]{32}$/.test(who.avatar) ? await hooks.serveAvatar?.(who.avatar, request) : null
    return own ?? portrait(avatarPresetSlotOf(who?.name || name), request)
  }
  const face = (account: string, name: string, request: Request): Promise<Response> => faceOf(people().get(account), name, request)
  /** Cards name who works on them by their pseudo: it is someone of the team, or no one known. */
  function teamFace(name: string, request: Request): Promise<Response> {
    const same = office.team.teamWith('users.view').map((a) => people().get(a)).filter((p) => p && p.name.trim().toLowerCase() === name.trim().toLowerCase())
    return faceOf(same.length === 1 ? same[0] : undefined, name, request)
  }

  const pictures = new Map<string, { at: number; picture: Promise<Picture | null> }>()
  async function fetchPicture(login: string): Promise<Picture | null> {
    try {
      const res = await (hooks.fetch ?? fetch)(`https://github.com/${encodeURIComponent(login)}.png?size=96`, { signal: AbortSignal.timeout(6000) })
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim()
      if (!res.ok || !/^image\/(?:png|jpeg|gif|webp)$/.test(type) || Number(res.headers.get('content-length') ?? 0) > MOST_BYTES) return null
      const bytes = await res.arrayBuffer()
      return bytes.byteLength && bytes.byteLength <= MOST_BYTES ? { type, bytes } : null
    } catch { return null }
  }
  /** Only for the accounts GitHub named here: this is no door to fetch anything else. */
  async function githubFace(login: string): Promise<Response> {
    const none = new Response(null, { status: 204, headers: { 'cache-control': 'private, max-age=600' } })
    if (!office.extension?.knowsGithubLogin?.(login)) return none
    const key = login.toLowerCase()
    let kept = pictures.get(key)
    if (!kept || Date.now() - kept.at > DAY) {
      const asked = { at: Date.now(), picture: fetchPicture(login) }
      pictures.set(key, kept = asked)
      void asked.picture.then((p) => { if (!p) asked.at = Date.now() - DAY + AGAIN })
    }
    const picture = await kept.picture
    return picture ? new Response(picture.bytes, { headers: { ...CACHED, 'content-type': picture.type } }) : none
  }
  return { face, teamFace, githubFace }
}
