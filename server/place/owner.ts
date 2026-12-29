import type { Store } from './store'

/**
 * Who leads a space (its Propriétaire): the Rooftop account that created it, kept in its settings. The one place
 * that says it, so the roles of feat/roles-simples (stepIn, C1) take it over at the merge: there, the owner step
 * of a place is its `admin` row, and this account is the one made `admin` when it comes in (see door.ts, hello).
 */
const OWNER = 'owner_account'

/** The account that leads this space, when it was created by one. */
export const ownerAccount = (store: Pick<Store, 'setting'>): string | null => store.setting(OWNER)

/** Is this account the space's Propriétaire? It then comes in without an invitation, from any device, and leads it. */
export const isOwner = (store: Pick<Store, 'setting'>, account: string | null | undefined): boolean =>
  !!account && ownerAccount(store) === account

/** A space just created by an account: that account leads it. */
export const setOwner = (store: Pick<Store, 'setSetting'>, account: string): void => store.setSetting(OWNER, account)
