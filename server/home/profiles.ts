import type { ServerWebSocket } from 'bun'
import { BANNER_DEFAULT, bannerColor } from '../../shared/banners'
import { SUPPORT_BOT_ID } from '../../shared/home'
import {
  cleanChatStyle, cleanMessagePersona, cleanProfileMood, cleanProfileName, DEFAULT_PROFILE_ID,
  isPresetAvatar, personaFromProfile, type ChatStyle, type MessagePersona, type Profile, type ProfileInput,
} from '../../shared/profiles'
import { hasForbiddenIdentityText, isReservedOfficialName } from '../services/safety'
import { isSupportName } from './keys'
import type { Home, HomeSession } from './types'

/** The profiles someone keeps, and the one they wear. */
export const openProfiles = (home: Home) => {
  const { db, tell, tellAll } = home
  const { onAvatar, onMood, onDisplayName } = home.given

  // ---- Single user profile (stored under id = DEFAULT_PROFILE_ID)
  interface RawProfile { id: string; is_default: number; name: string; avatar: string | null; color: string; style: string | null }
  const toProfile = (r: RawProfile, mood: string): Profile => {
    let style: ChatStyle | undefined
    if (r.style) { try { style = cleanChatStyle(JSON.parse(r.style)) } catch { /* ignore */ } }
    return {
      id: r.id,
      ...(r.is_default === 1 ? { default: true as const } : {}),
      name: r.name,
      ...(r.avatar ? { avatar: r.avatar } : {}),
      ...(mood ? { mood } : {}),
      color: bannerColor(r.color),
      ...(style ? { style } : {}),
    }
  }
  const ensureDefaultProfile = (account: string): void => {
    const existing = db.query('SELECT 1 FROM profiles WHERE account = ? AND id = ?').get(account, DEFAULT_PROFILE_ID)
    if (existing) return
    const person = home.people.row(account)
    if (!person) return
    db.query('INSERT OR IGNORE INTO profiles (account, id, is_default, name, avatar, bio, color, prefix, style, updated) VALUES (?, ?, 1, ?, ?, NULL, ?, NULL, NULL, ?)').run(
      account, DEFAULT_PROFILE_ID, person.name, person.avatar, bannerColor(person.color), Date.now(),
    )
  }
  const profilesOf = (account: string): Profile[] => {
    ensureDefaultProfile(account)
    const rows = db.query('SELECT id, is_default, name, avatar, color, style FROM profiles WHERE account = ? AND id = ?').all(account, DEFAULT_PROFILE_ID) as RawProfile[]
    // The mood is the person's, as it shows now: one that ended is not offered again.
    const person = home.people.row(account)
    const { mood } = home.people.activeMoodOf(person)
    return rows.map((one) => ({
      ...toProfile(one, mood),
      ...(person?.profile_banner ? { profileBanner: person.profile_banner } : {}),
    }))
  }
  const syncActiveToPeople = (account: string): { avatarChanged: boolean; displayChanged: boolean; nextAvatar: string | null; nextName: string } => {
    const prev = home.people.row(account)
    const list = profilesOf(account)
    const active = list[0]
    if (!active || !prev) return { avatarChanged: false, displayChanged: false, nextAvatar: prev?.avatar ?? null, nextName: prev?.display_name ?? prev?.name ?? '' }
    const nextColor = bannerColor(active.color)
    const nextDisplay = active.name && active.name !== prev.name ? active.name : null
    const nextAvatar = active.avatar ?? null
    db.query('UPDATE people SET color = ?, bio = NULL, display_name = ?, avatar = ?, active_profile = ? WHERE account = ?').run(
      nextColor, nextDisplay, nextAvatar, DEFAULT_PROFILE_ID, account,
    )
    return {
      avatarChanged: (prev.avatar ?? null) !== nextAvatar,
      displayChanged: (prev.display_name ?? null) !== nextDisplay,
      nextAvatar,
      nextName: active.name || prev.name,
    }
  }
  const tellProfiles = (account: string): void => {
    tellAll(account, {
      t: 'profiles',
      profiles: profilesOf(account),
    })
  }
  const cleanAvatarChoice = (raw: unknown): string | null | undefined => {
    if (raw === undefined) return undefined
    if (raw === null || raw === '') return null
    if (typeof raw !== 'string') return undefined
    if (isPresetAvatar(raw) || home.files.isPicture(raw)) return raw
    return undefined
  }
  const saveProfile = (ws: ServerWebSocket<HomeSession>, account: string, input: ProfileInput): void => {
    ensureDefaultProfile(account)
    const person = home.people.row(account)
    if (!person) return
    const requestedId = typeof input.id === 'string' ? input.id.trim() : ''
    if (requestedId && requestedId !== DEFAULT_PROFILE_ID) return tell(ws, { t: 'error', code: 'bad' })
    const existing = profilesOf(account)[0]
    const prevName = existing?.name ?? person.name
    const name = input.name !== undefined ? cleanProfileName(input.name) : prevName
    const changingName = input.name !== undefined && name.toLowerCase() !== prevName.toLowerCase()
    if (
      !name
      || (account !== SUPPORT_BOT_ID && (isSupportName(name) || (changingName && isReservedOfficialName(name))))
      || (input.name !== undefined && hasForbiddenIdentityText(name))
    ) {
      return tell(ws, { t: 'error', code: 'bad' })
    }
    const image = input.profileBanner
    const bannerChanged = image !== undefined && image !== person.profile_banner
    if (bannerChanged && image !== null && (typeof image !== 'string' || !home.files.canWearBanner(account, image))) {
      return tell(ws, { t: 'error', code: 'bad' })
    }
    const avatarIn = cleanAvatarChoice(input.avatar)
    const avatar = avatarIn === undefined ? (existing?.avatar ?? null) : avatarIn
    const mood = cleanProfileMood(input.mood)
    if (input.mood !== undefined && mood && hasForbiddenIdentityText(mood)) {
      return tell(ws, { t: 'error', code: 'bad' })
    }
    const moodChanged = input.mood !== undefined && home.people.wearMood(account, { mood })
    const color = input.color !== undefined ? bannerColor(input.color) : (existing?.color ?? BANNER_DEFAULT)
    const style = input.style === null ? null : (input.style !== undefined ? (cleanChatStyle(input.style) ?? null) : (existing?.style ?? null))
    db.query(`INSERT INTO profiles (account, id, is_default, name, avatar, bio, color, prefix, style, updated)
      VALUES (?, ?, 1, ?, ?, NULL, ?, NULL, ?, ?)
      ON CONFLICT (account, id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar, bio = NULL, color = excluded.color, prefix = NULL, style = excluded.style, updated = excluded.updated`)
      .run(account, DEFAULT_PROFILE_ID, name, avatar, color, style ? JSON.stringify(style) : null, Date.now())
    if (bannerChanged) db.query('UPDATE people SET profile_banner = ? WHERE account = ?').run(image, account)
    const { avatarChanged, displayChanged, nextAvatar, nextName } = syncActiveToPeople(account)
    home.presence.tellSelf(account)
    home.presence.spread(account)
    // Publish the updated member card to hosted rooms even when only the banner changed.
    if (bannerChanged) home.given.onStatus?.(account)
    if (avatarChanged || displayChanged) {
      for (const gid of home.groups.groupsOf(account)) home.groups.groupChanged(gid)
    }
    if (avatarChanged) onAvatar?.(account, nextAvatar)
    if (moodChanged) onMood?.(account, mood)
    if (displayChanged) onDisplayName?.(account, nextName)
    tellProfiles(account)
  }

  const activePersonaOf = (account: string): MessagePersona | undefined => {
    const person = home.people.row(account)
    const profile = profilesOf(account)[0]
    if (!profile) return undefined
    const realHandle = person?.name ?? ''
    const style = cleanChatStyle(profile.style)
    const color = bannerColor(profile.color)
    const needsPersona = (!!profile.name && profile.name !== realHandle) || !!style || color !== BANNER_DEFAULT
    if (!needsPersona) return undefined
    const cleaned = cleanMessagePersona(personaFromProfile(profile, realHandle, style ?? null), realHandle)
    if (cleaned?.avatar && !isPresetAvatar(cleaned.avatar) && !home.files.isPicture(cleaned.avatar)) {
      delete cleaned.avatar
    }
    return cleaned
  }

  return { ensureDefaultProfile, profilesOf, activePersonaOf, syncActiveToPeople, tellProfiles, saveProfile }
}
