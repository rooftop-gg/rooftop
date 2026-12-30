/** Settings and devices icons. */

import type { IconMeta } from './types'
import { arcBand, chevronPoly, circle, crossPlus, gearPath, poly, rrect } from './geometry'

export const SETTINGS_ICONS: IconMeta[] = [
  {
    name: 'settings',
    category: 'settings',
    fr: 'Réglages',
    en: 'Settings',
    tags: ['gear', 'preferences', 'config', 'parametres'],
    d: gearPath(),
    evenOdd: true,
  },
  {
    name: 'sliders',
    category: 'settings',
    fr: 'Apparence & Overlay',
    en: 'Appearance & Sliders',
    tags: ['tune', 'theme', 'mixer', 'overlay'],
    // Precision 2-row Control Center faders with crisp hollow ring knobs and clean track gaps
    d: [
      rrect(3.0, 7.0, 8.0, 2.0, 1.0),
      rrect(18.6, 7.0, 2.4, 2.0, 1.0),
      circle(14.8, 8.0, 3.0),
      circle(14.8, 8.0, 1.25),
      rrect(3.0, 15.0, 2.4, 2.0, 1.0),
      rrect(13.0, 15.0, 8.0, 2.0, 1.0),
      circle(9.2, 16.0, 3.0),
      circle(9.2, 16.0, 1.25),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'palette',
    category: 'settings',
    fr: 'Thèmes / Apparence',
    en: 'Themes / Appearance',
    tags: ['theme', 'color', 'appearance', 'couleur', 'apparence', 'style'],
    d: [
      'M12.0 21.5A9.5 9.5 0 1 1 21.5 12.0C21.5 13.7 20.2 14.8 18.5 14.8H16.8C15.1 14.8 14.4 16.0 14.9 17.6C15.5 19.6 14.2 21.5 12.0 21.5Z',
      circle(6.8, 13.4, 1.6),
      circle(8.2, 8.2, 1.6),
      circle(13.2, 6.7, 1.6),
      circle(17.1, 10.1, 1.6),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'bot',
    category: 'settings',
    fr: 'Agent IA',
    en: 'AI Agent',
    tags: ['ai', 'agent', 'robot', 'mcp', 'automation', 'ia'],
    d: [
      // Lollipop antenna ending cleanly at head top y=7.4 (zero evenodd overlap)
      'M11.0 7.4V5.21A1.65 1.65 0 1 1 13.0 5.21V7.4Z',
      // Squircle robot head + side ear nubs + twin negative-space eyes
      rrect(4.0, 7.4, 16.0, 13.2, 3.6),
      'M4.0 11.7V16.3H3.1A1.0 1.0 0 0 1 2.1 15.3V12.7A1.0 1.0 0 0 1 3.1 11.7Z',
      'M20.0 11.7H20.9A1.0 1.0 0 0 1 21.9 12.7V15.3A1.0 1.0 0 0 1 20.9 16.3H20.0Z',
      circle(8.9, 14.0, 1.8),
      circle(15.1, 14.0, 1.8),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'keyboard',
    category: 'settings',
    fr: 'Touche / Raccourci',
    en: 'Keyboard / Keybind',
    tags: ['ptt', 'shortcut', 'clavier', 'touche'],
    d: [
      rrect(2.0, 4.6, 20.0, 14.8, 2.8),
      rrect(5.0, 7.6, 2.2, 2.2, 0.55),
      rrect(8.9, 7.6, 2.2, 2.2, 0.55),
      rrect(12.9, 7.6, 2.2, 2.2, 0.55),
      rrect(16.8, 7.6, 2.2, 2.2, 0.55),
      rrect(5.0, 11.2, 2.2, 2.2, 0.55),
      rrect(16.8, 11.2, 2.2, 2.2, 0.55),
      rrect(7.2, 14.8, 9.6, 2.0, 0.9),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'smartphone',
    category: 'settings',
    fr: 'Téléphone',
    en: 'Smartphone',
    tags: ['mobile', 'ios', 'android', 'device'],
    d: [
      rrect(5.4, 2.2, 13.2, 19.6, 2.8),
      rrect(7.8, 5.0, 8.4, 12.2, 1.0),
      circle(12.0, 19.3, 1.05),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'globe',
    category: 'settings',
    fr: 'Langue / Web',
    en: 'Language / Web',
    tags: ['lang', 'world', 'web', 'browser'],
    // Clean solid globe with 4 crisp latitude/longitude window cutouts (zero evenodd overlap!)
    d: [
      circle(12, 12, 9.6),
      // 4 carved inner globe panels (top-left, top-right, bottom-left, bottom-right) + center oval halves
      'M4.9 11.1A7.3 7.3 0 0 1 10.2 5.0C8.8 6.8 8.0 8.9 7.8 11.1Z',
      'M19.1 11.1H16.2C16.0 8.9 15.2 6.8 13.8 5.0A7.3 7.3 0 0 1 19.1 11.1Z',
      'M4.9 12.9H7.8C8.0 15.1 8.8 17.2 10.2 19.0A7.3 7.3 0 0 1 4.9 12.9Z',
      'M19.1 12.9A7.3 7.3 0 0 1 13.8 19.0C15.2 17.2 16.0 15.1 16.2 12.9Z',
      'M9.6 11.1C9.8 8.7 10.7 6.5 12.0 5.1C13.3 6.5 14.2 8.7 14.4 11.1Z',
      'M9.6 12.9H14.4C14.2 15.3 13.3 17.5 12.0 18.9C10.7 17.5 9.8 15.3 9.6 12.9Z',
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'clock',
    category: 'settings',
    fr: 'Horloge / Absent',
    en: 'Clock / Away',
    tags: ['away', 'idle', 'time', 'absent', 'ephemere'],
    d: [
      circle(12, 12, 9.6),
      chevronPoly([[12, 6.4], [12, 12.1], [16.1, 14.3]], 2.15),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'calendar',
    category: 'settings',
    fr: 'Calendrier / Événement',
    en: 'Calendar / Event',
    tags: ['calendar', 'event', 'date', 'schedule', 'agenda', 'evenement'],
    d: [
      // Twin top binder posts flush with calendar top edge y=4.8 (zero evenodd overlap)
      'M6.8 4.8V3.2A1.1 1.1 0 1 1 9.0 3.2V4.8Z',
      'M15.0 4.8V3.2A1.1 1.1 0 1 1 17.2 3.2V4.8Z',
      // Solid squircle frame + carved page window + solid highlighted event day tile
      rrect(2.8, 4.8, 18.4, 16.6, 3.0),
      rrect(5.0, 9.4, 14.0, 9.8, 1.5),
      rrect(7.2, 11.6, 3.8, 3.8, 1.0),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'info',
    category: 'settings',
    fr: 'Information',
    en: 'Info',
    tags: ['help', 'about', 'details', 'aide'],
    d: [
      circle(12, 12, 9.6),
      circle(12, 7.6, 1.3),
      rrect(10.85, 10.6, 2.3, 6.6, 1.15),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'refresh-cw',
    category: 'settings',
    fr: 'Actualiser',
    en: 'Refresh',
    tags: ['reload', 'sync', 'devices', 'update'],
    d: [
      arcBand(12, 12, 7.8, 2.2, 20, 316),
      poly([[18.6, 3.0], [21.2, 9.2], [14.6, 8.6]]),
    ].join(''),
  },
  {
    name: 'square',
    category: 'settings',
    fr: 'Arrêter / Fenêtre',
    en: 'Stop / Window',
    tags: ['stop', 'window', 'maximize', 'rec'],
    d: rrect(4.4, 4.4, 15.2, 15.2, 3.2),
  },
  {
    name: 'gamepad-2',
    category: 'settings',
    fr: 'Jeux / Overlay',
    en: 'Gaming',
    tags: ['game', 'overlay', 'play', 'jeu'],
    d: [
      'M7.0 5.6H17.0C19.5 5.6 21.1 7.3 21.6 9.8L22.2 14.4C22.5 17.0 20.7 19.0 18.4 19.0C17.1 19.0 16.1 18.4 15.3 17.3L14.2 15.8H9.8L8.7 17.3C7.9 18.4 6.9 19.0 5.6 19.0C3.3 19.0 1.5 17.0 1.8 14.4L2.4 9.8C2.9 7.3 4.5 5.6 7.0 5.6Z',
      // Single non-overlapping D-pad cross cutout left + twin action dots right
      crossPlus(7.8, 10.8, 2.3, 1.55),
      circle(15.2, 12.0, 1.15),
      circle(17.7, 9.6, 1.15),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'apple',
    category: 'settings',
    fr: 'Apple / macOS',
    en: 'Apple / macOS',
    tags: ['apple', 'macos', 'mac', 'ios', 'platform'],
    d: [
      // Sculpted solid apple silhouette + angled Rooftop Blade leaf above (zero overlap)
      'M12.1 7.6C10.6 7.6 9.6 6.8 8.2 6.8C5.4 6.8 3.4 9.2 3.4 12.7C3.4 16.6 6.0 21.2 8.5 21.2C9.6 21.2 10.4 20.5 11.9 20.5C13.4 20.5 14.2 21.2 15.3 21.2C17.3 21.2 19.2 18.7 20.1 16.4C17.8 15.5 17.4 12.3 19.6 11.0C18.5 9.2 16.9 7.8 15.0 7.7C13.8 7.6 13.0 7.6 12.1 7.6Z',
      'M15.4 2.4C13.3 2.6 11.7 4.3 11.9 6.3C14.0 6.4 15.7 4.6 15.4 2.4Z',
    ].join(''),
  },
  {
    name: 'android',
    category: 'settings',
    fr: 'Android',
    en: 'Android',
    tags: ['android', 'mobile', 'phone', 'platform'],
    // Single continuous dome + twin angled antennae silhouette with negative-space circle eyes
    d: [
      'M5.0 19.2A1.6 1.6 0 0 1 3.4 17.6V16.8C3.4 14.1 4.6 11.7 6.5 10.1L4.7 6.8A0.95 0.95 0 0 1 6.35 5.9L8.3 9.4C9.4 8.9 10.7 8.6 12.0 8.6C13.3 8.6 14.6 8.9 15.7 9.4L17.65 5.9A0.95 0.95 0 0 1 19.3 6.8L17.5 10.1C19.4 11.7 20.6 14.1 20.6 16.8V17.6A1.6 1.6 0 0 1 19.0 19.2Z',
      circle(8.4, 14.4, 1.35),
      circle(15.6, 14.4, 1.35),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'windows',
    category: 'settings',
    fr: 'Windows',
    en: 'Windows',
    tags: ['windows', 'pc', 'desktop', 'platform'],
    d: [
      rrect(2.8, 2.8, 8.3, 8.3, 1.6),
      rrect(12.9, 2.8, 8.3, 8.3, 1.6),
      rrect(2.8, 12.9, 8.3, 8.3, 1.6),
      rrect(12.9, 12.9, 8.3, 8.3, 1.6),
    ].join(''),
  },
  {
    name: 'linux',
    category: 'settings',
    fr: 'Linux',
    en: 'Linux',
    tags: ['linux', 'tux', 'penguin', 'desktop', 'platform'],
    // Sculpted Tux penguin silhouette with negative-space eyes and oval belly
    d: [
      'M12.0 2.4C14.7 2.4 16.4 4.2 16.4 7.0C16.4 8.1 16.2 9.0 16.7 9.8C18.0 11.4 19.4 13.4 19.4 15.4C19.4 16.4 18.6 17.0 17.7 16.8C17.4 18.1 16.9 19.0 16.4 19.6L18.0 20.4A1.0 1.0 0 0 1 17.5 22.0H13.4A1.0 1.0 0 0 1 12.5 20.6H11.5A1.0 1.0 0 0 1 10.6 22.0H6.5A1.0 1.0 0 0 1 6.0 20.4L7.6 19.6C7.1 19.0 6.6 18.1 6.3 16.8C5.4 17.0 4.6 16.4 4.6 15.4C4.6 13.4 6.0 11.4 7.3 9.8C7.8 9.0 7.6 8.1 7.6 7.0C7.6 4.2 9.3 2.4 12.0 2.4Z',
      circle(10.2, 6.4, 1.0),
      circle(13.8, 6.4, 1.0),
      'M12.0 11.2C14.5 11.2 15.8 13.4 15.5 16.2C15.3 18.0 13.9 19.1 12.0 19.1C10.1 19.1 8.7 18.0 8.5 16.2C8.2 13.4 9.5 11.2 12.0 11.2Z',
    ].join(''),
    evenOdd: true,
  },
]
