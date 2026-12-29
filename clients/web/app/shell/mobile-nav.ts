/**
 * Pure navigation helpers for mobile/compact server rooms and deleted-channel recovery.
 */

export interface RoomBackState {
  compact: boolean
  inVoice: boolean
  browseHall: boolean
  readRoom: string | null
  reading: boolean
  mobileMembersOpen: boolean
  mobileServersOpen: boolean
  tab: string
  homeOpen: boolean
}

export interface RoomBackResult {
  browseHall: boolean
  readRoom: string | null
  reading: boolean
  mobileMembersOpen: boolean
  mobileServersOpen: boolean
  closeHome: boolean
  switchToCommunity: boolean
}

/**
 * Computes the next view state when pressing `#roomback` ("Back to server"):
 * returns to the active server's channel list (never Home), preserving `readRoom` while in voice.
 */
export function resolveRoomBack(state: RoomBackState): RoomBackResult {
  const nextReadRoom = state.inVoice ? state.readRoom : null
  return {
    browseHall: true,
    readRoom: nextReadRoom,
    reading: state.compact ? false : state.reading,
    mobileMembersOpen: state.compact ? false : state.mobileMembersOpen,
    mobileServersOpen: state.compact ? true : state.mobileServersOpen,
    closeHome: true,
    switchToCommunity: state.tab !== 'community',
  }
}

export interface DeletedRoomViewState {
  compact: boolean
  tab: string
  inDm: boolean
  inPrefs: boolean
  homeOpen: boolean
  browseHall: boolean
}

export interface DeletedRoomResult {
  shouldNavigate: boolean
  showToast: boolean
  browseHall: boolean
  clearReading: boolean
  mobileMembersOpen: boolean
  mobileServersOpen: boolean
  closeHome: boolean
}

/**
 * Computes how the UI should react when `searchState.readRoom` disappears from the server's
 * channel list. Only navigates and toasts when that deleted room was actually on screen; users
 * currently on Home, in a DM, or in Settings stay undisturbed (never clearing `inboxState.reading`
 * while a DM is open).
 */
export function resolveDeletedReadRoom(state: DeletedRoomViewState): DeletedRoomResult {
  const viewingDeletedRoom = state.tab === 'community' && !state.inDm && !state.inPrefs && !state.homeOpen && !state.browseHall
  if (!viewingDeletedRoom) {
    return {
      shouldNavigate: false,
      showToast: false,
      browseHall: true,
      clearReading: !state.inDm,
      mobileMembersOpen: false,
      mobileServersOpen: false,
      closeHome: false,
    }
  }
  return {
    shouldNavigate: true,
    showToast: true,
    browseHall: true,
    clearReading: true,
    mobileMembersOpen: false,
    mobileServersOpen: state.compact,
    closeHome: state.compact,
  }
}
