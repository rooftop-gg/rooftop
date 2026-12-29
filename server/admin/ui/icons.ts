import { ICONS } from '../../../clients/web/icons'

/** The icons this page draws, all from Rooftop's own set. */
export const PAGE_ICONS = [
  'android', 'apple', 'arrow-left', 'audio-lines', 'ban', 'bar-chart', 'bug', 'check', 'chevron-down', 'chevron-left', 'chevron-right', 'circle-dot', 'clock', 'copy', 'download', 'external-link',
  'eye', 'eye-off', 'file-text', 'flag', 'gamepad-2', 'github', 'globe', 'hash', 'headphones', 'house', 'image-plus', 'info', 'layout-dashboard', 'link', 'linux', 'lock', 'log-in', 'message-square', 'mic', 'monitor',
  'more', 'package', 'panel-left-close', 'panel-left-open', 'palette', 'pause', 'pencil', 'plus', 'refresh-cw', 'reply', 'rocket', 'screen-share', 'search', 'send', 'server', 'shield', 'smartphone', 'sparkles', 'star', 'tag', 'terminal',
  'trash-2', 'unlock', 'user', 'user-minus', 'user-plus', 'user-x', 'users', 'video', 'volume-2', 'windows', 'x', 'zap',
] as const
export type PageIcon = (typeof PAGE_ICONS)[number]

/** Solid-stencil icons specific to the admin back-office (same Blade grammar as src/icons.ts). */
const ADMIN_ICONS: Record<string, string> = {
  'layout-dashboard': '<path fill="currentColor" stroke="none" d="M3 4.8A1.8 1.8 0 0 1 4.8 3H9.6A1.8 1.8 0 0 1 11.4 4.8V11.2A1.8 1.8 0 0 1 9.6 13H4.8A1.8 1.8 0 0 1 3 11.2ZM12.6 4.8A1.8 1.8 0 0 1 14.4 3H19.2A1.8 1.8 0 0 1 21 4.8V7.6A1.8 1.8 0 0 1 19.2 9.4H14.4A1.8 1.8 0 0 1 12.6 7.6ZM12.6 12.8A1.8 1.8 0 0 1 14.4 11H19.2A1.8 1.8 0 0 1 21 12.8V19.2A1.8 1.8 0 0 1 19.2 21H14.4A1.8 1.8 0 0 1 12.6 19.2ZM3 16.4A1.8 1.8 0 0 1 4.8 14.6H9.6A1.8 1.8 0 0 1 11.4 16.4V19.2A1.8 1.8 0 0 1 9.6 21H4.8A1.8 1.8 0 0 1 3 19.2Z"/>',
  github: '<path fill="currentColor" stroke="none" fill-rule="evenodd" clip-rule="evenodd" d="M12 2.2A9.8 9.8 0 0 0 8.9 21.3C9.39 21.39 9.57 21.09 9.57 20.83V19.04C6.83 19.63 6.26 17.88 6.26 17.88C5.81 16.74 5.17 16.44 5.17 16.44C4.28 15.83 5.24 15.84 5.24 15.84C6.22 15.91 6.74 16.85 6.74 16.85C7.62 18.35 9.04 17.92 9.6 17.67C9.69 17.04 9.94 16.6 10.22 16.36C8.04 16.11 5.75 15.27 5.75 11.51C5.75 10.44 6.13 9.57 6.76 8.88C6.66 8.63 6.32 7.64 6.86 6.29C6.86 6.29 7.68 6.03 9.56 7.3A9.4 9.4 0 0 1 12 6.97A9.4 9.4 0 0 1 14.44 7.3C16.32 6.03 17.14 6.29 17.14 6.29C17.68 7.64 17.34 8.63 17.24 8.88C17.87 9.57 18.25 10.44 18.25 11.51C18.25 15.28 15.95 16.11 13.76 16.35C14.11 16.65 14.42 17.25 14.42 18.17V20.83C14.42 21.09 14.6 21.4 15.1 21.3A9.8 9.8 0 0 0 12 2.2Z"/>',
}

export const DOOR_ICONS = ['check', 'chevron-down', 'eye', 'eye-off', 'globe'] as const

/** Minimal sprite for the unauthenticated Sign-In door (only the 5 icons it uses). */
export const DOOR_SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${DOOR_ICONS.map((name) => `<symbol id="i-${name}" viewBox="0 0 24 24">${ICONS[name] ?? ADMIN_ICONS[name]}</symbol>`).join('')}</svg>`

/** Drawn once at the top of the authenticated admin shell, then used by name. */
export const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${PAGE_ICONS.map((name) => `<symbol id="i-${name}" viewBox="0 0 24 24">${ICONS[name] ?? ADMIN_ICONS[name]}</symbol>`).join('')}</svg>`

export const ico = (name: PageIcon): string => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`
