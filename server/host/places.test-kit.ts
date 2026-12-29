import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostPlaces, type PlaceCard } from './places'

/** A place as small as can be: a folder with a base file, its name, and whether it is shut. */
interface Fake { name: string; called: string; shut: boolean; online: number; voice: number; accounts: string[]; owner: string | null }
export function host(dir: string, extra: { most?: number; mostPerAccount?: number } = {}) {
  let opens = 0
  const hosting = hostPlaces<Fake>({
    domain: 'places.test',
    folder: dir,
    most: extra.most ?? 10_000,
    mostPerAccount: extra.mostPerAccount,
    open: (name, where) => { opens += 1; mkdirSync(where, { recursive: true }); writeFileSync(join(where, 'rooftop.db'), ''); return { name, called: name, shut: false, online: 0, voice: 0, accounts: [], owner: null } },
    made: (place, called, meta) => { place.called = called; place.owner = meta?.owner ?? null; return 'key' },
    shut: (place) => { place.shut = true },
    idle: (place) => place.online === 0 && place.voice === 0,
    members: (place) => place.accounts.map((account) => ({ account, name: account, admin: false, mod: false, left: false, joined: 1 })),
    card: (place): PlaceCard => ({ called: place.called, access: 'public', tags: [], about: '', owner: place.owner, members: 1, rooms: 1, locked: false, shared: false }),
  })
  return { hosting, opens: () => opens }
}
