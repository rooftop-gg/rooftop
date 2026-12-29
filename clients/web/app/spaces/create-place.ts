/** Creating a server on Rooftop: the one call, and what is said when it fails. */
import { spaceBase } from '../../../../shared/spaces'
import { lang } from '../../words'
import { addresses, norm, rooftop } from '../core'
import { home, tr } from '../index'
import { type ClassifiedCreatePlaceError, classifyCreatePlaceError, fetchWithTimeout, placeHttpErrorCode } from './create-space-error'

/** Waits so long, then fails with `code`. */
export const within = <T>(work: Promise<T>, ms: number, code = 'timeout'): Promise<T> => new Promise((resolve, reject) => {
  const id = setTimeout(() => reject(new Error(code)), ms)
  work.then((value) => { clearTimeout(id); resolve(value) }, (err) => { clearTimeout(id); reject(err) })
})

/** The address of the new server. One made right before the answer was lost counts: our servers say so. */
export async function createPlace(name: string, access: 'private' | 'public'): Promise<string> {
  try {
    const pass = await within(rooftop.account.pass(new URL(addresses.front).hostname), 8000, 'account').catch(() => null)
    if (!pass) throw new Error('account')
    const res = await fetchWithTimeout(`${addresses.front.replace(/\/$/, '')}/api/places`, {
      method: 'POST',
      headers: { authorization: `Bearer ${pass}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name, access, lang }),
    }, 15000)
    const data = await res.json().catch(() => ({})) as { address?: string; error?: string; max?: number }
    if (!res.ok || !data.address) throw new Error(placeHttpErrorCode(res.status, data))
    return data.address
  } catch (err) {
    const { kind } = classifyCreatePlaceError(err)
    const made = kind === 'timeout' || kind === 'name' ? home.spaces.find((s) => s.owner && norm(s.name) === norm(name)) : undefined
    const base = made ? spaceBase(addresses.front, made.slug) : ''
    if (base) return base
    throw err
  }
}

export function createPlaceErrorText({ kind, limitMax }: ClassifiedCreatePlaceError): string {
  switch (kind) {
    case 'name': return tr('Ce nom est pris ou ne va pas : essaie un autre.', 'That name is taken or not valid: try another.')
    case 'limit': return tr(`Limite de ${limitMax ?? 5} serveurs atteinte. Supprime un de tes serveurs pour en créer un nouveau.`, `You reached the limit of ${limitMax ?? 5} servers. Delete one of your servers to create a new one.`)
    case 'full': return tr("Plus de place pour un nouveau serveur pour l'instant.", 'No room for a new server right now.')
    case 'slow': return tr('Doucement : réessaie dans un moment.', 'Slow down: try again in a moment.')
    case 'account': return tr('Connecte-toi pour créer un serveur.', 'Sign in to create a server.')
    case 'timeout': return tr('Délai dépassé : vérifie si ton serveur apparaît dans la barre à gauche.', 'Request timed out: check if your server appears in the left sidebar.')
    case 'network': return tr("Impossible de joindre le serveur Rooftop pour l'instant.", 'Could not reach the Rooftop server right now.')
    default: return tr("Le serveur n'a pas pu être créé.", 'The server could not be created.')
  }
}
