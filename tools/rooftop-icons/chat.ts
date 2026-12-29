/** Chat and social icons. */

import type { IconMeta } from './types'
import { arcBand, bladeBar, circle, crossPlus, pill, pillCW, rooftopSlash, rrect, starPath } from './geometry'
import { BELL_BASE, SMILE_FACE } from './bases'

export const CHAT_ICONS: IconMeta[] = [
  {
    name: 'message-square',
    category: 'chat',
    fr: 'Messages / Chat',
    en: 'Chat / Messages',
    tags: ['chat', 'dm', 'discussion', 'bubble'],
    d: [
      'M5.4 3.2H18.6A2.8 2.8 0 0 1 21.4 6.0V15.4A2.8 2.8 0 0 1 18.6 18.2H8.4L4.2 21.4A1.0 1.0 0 0 1 2.6 20.6V6.0A2.8 2.8 0 0 1 5.4 3.2Z',
      // Crisp punched-out chat bars
      rrect(6.6, 8.1, 10.8, 1.9, 0.95),
      rrect(6.6, 11.8, 7.2, 1.9, 0.95),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'send',
    category: 'chat',
    fr: 'Envoyer',
    en: 'Send',
    tags: ['message', 'submit', 'blade', 'paper-plane'],
    // Signature R-Blade jet dart with clean diagonal cutout notch
    d: 'M21.4 3.4A1.2 1.2 0 0 0 19.9 2.3L3.1 8.8A1.2 1.2 0 0 0 3.2 11.1L9.6 13.2L16.3 7.7L10.8 14.4L12.9 20.8A1.2 1.2 0 0 0 15.2 20.9Z',
  },
  {
    name: 'reply',
    category: 'chat',
    fr: 'Répondre',
    en: 'Reply',
    tags: ['quote', 'answer', 'message'],
    d: [
      'M9.6 6.2A1.1 1.1 0 0 0 7.8 5.4L2.7 10.2A1.2 1.2 0 0 0 2.7 12.0L7.8 16.8A1.1 1.1 0 0 0 9.6 16.0V12.4H13.6C16.6 12.4 18.7 14.2 18.9 17.5A1.15 1.15 0 0 0 21.2 17.4C21.2 12.4 18.1 9.6 13.6 9.6H9.6Z',
    ].join(''),
  },
  {
    name: 'smile',
    category: 'chat',
    fr: 'Emoji',
    en: 'Emoji',
    tags: ['react', 'happy', 'face', 'chat'],
    d: SMILE_FACE,
    evenOdd: true,
  },
  {
    name: 'smile-plus',
    category: 'chat',
    fr: 'Ajouter une réaction',
    en: 'Add reaction',
    tags: ['emoji', 'react', 'plus', 'chat'],
    d: [
      circle(10.2, 13.6, 7.9),
      circle(7.7, 11.8, 1.2),
      circle(12.7, 11.8, 1.2),
      arcBand(10.2, 13.2, 3.7, 1.6, 28, 152),
      crossPlus(18.8, 5.2, 3.1, 1.85),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'gif',
    category: 'chat',
    fr: 'GIF',
    en: 'GIF',
    tags: ['meme', 'animation', 'chat', 'picker'],
    d: [
      rrect(2.0, 4.4, 20.0, 15.2, 3.2),
      // Crisp punched-out G, I, F letterforms
      'M9.8 9.2H6.6A1.4 1.4 0 0 0 5.2 10.6V13.4A1.4 1.4 0 0 0 6.6 14.8H8.6A1.4 1.4 0 0 0 10.0 13.4V11.6H7.6V12.8H8.5V13.3H6.7V10.7H9.8Z',
      rrect(11.4, 9.2, 1.7, 5.6, 0.6),
      'M14.7 9.2H19.0V10.7H16.4V11.6H18.4V13.0H16.4V14.8H14.7Z',
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'zap',
    category: 'chat',
    fr: 'Wizz / Éclair',
    en: 'Nudge / Zap',
    tags: ['wizz', 'nudge', 'flash', 'lightning', 'msn', 'ping', 'eclair'],
    // Dynamic symmetric Rooftop Blade lightning bolt
    d: 'M13.3 2.7Q14.15 1.75 13.95 3.0L12.7 10.9H18.3Q19.77 10.9 18.9 11.9L10.7 21.3Q9.85 22.25 10.05 21.0L11.3 13.1H5.7Q4.23 13.1 5.1 12.1Z',
  },
  {
    name: 'megaphone',
    category: 'chat',
    fr: 'Annonce / Mégaphone',
    en: 'Announcement / Megaphone',
    tags: ['announcement', 'broadcast', 'readonly', 'annonce', 'diffusion'],
    d: [
      'M5.0 7.4H8.0L19.0 3.0A1.4 1.4 0 0 1 20.9 4.3V16.5A1.4 1.4 0 0 1 19.0 17.8L8.0 13.4H5.0A2.0 2.0 0 0 1 3.0 11.4V9.4A2.0 2.0 0 0 1 5.0 7.4Z',
      pill(7.3, 16.0, 8.8, 20.0, 3.0),
    ].join(''),
  },
  {
    name: 'star',
    category: 'chat',
    fr: 'Épingler favori',
    en: 'Star',
    tags: ['favorite', 'pin', 'admin', 'favori'],
    d: starPath(12, 12.2, 9.8, 4.6, 5, -90),
  },
  {
    name: 'sparkles',
    category: 'chat',
    fr: 'Nouveautés / Rapide',
    en: 'Sparkles',
    tags: ['new', 'ai', 'magic', 'setup', 'nouveautes'],
    d: [
      // Sharp twilight 4-point diamond star + companion sparkle
      'M10.4 2.3L12.7 8.1L18.5 10.4L12.7 12.7L10.4 18.5L8.1 12.7L2.3 10.4L8.1 8.1Z',
      'M18.4 14.4L19.4 16.9L21.9 17.9L19.4 18.9L18.4 21.4L17.4 18.9L14.9 17.9L17.4 16.9Z',
    ].join(''),
  },
  {
    name: 'chest',
    category: 'chat',
    fr: 'Coffre / Inventaire',
    en: 'Chest / Inventory',
    tags: ['loot', 'chest', 'inventory', 'reward', 'coffre'],
    d: 'M6.2 4.4H17.8A3.6 3.6 0 0 1 21.4 8.0V10.4H14.8V9.8A1.6 1.6 0 0 0 13.2 8.2H10.8A1.6 1.6 0 0 0 9.2 9.8V10.4H2.6V8.0A3.6 3.6 0 0 1 6.2 4.4ZM2.6 12.1H9.2V13.6A1.6 1.6 0 0 0 10.8 15.2H13.2A1.6 1.6 0 0 0 14.8 13.6V12.1H21.4V17.4A2.6 2.6 0 0 1 18.8 20.0H5.2A2.6 2.6 0 0 1 2.6 17.4ZM10.7 9.7H13.3A0.6 0.6 0 0 1 13.9 10.3V13.1A0.6 0.6 0 0 1 13.3 13.7H10.7A0.6 0.6 0 0 1 10.1 13.1V10.3A0.6 0.6 0 0 1 10.7 9.7ZM11.35 11.7A0.65 0.65 0 1 0 12.65 11.7A0.65 0.65 0 1 0 11.35 11.7Z',
    evenOdd: true,
  },
  {
    name: 'bell',
    category: 'chat',
    fr: 'Notifications',
    en: 'Notifications',
    tags: ['alert', 'push', 'ring', 'alerte'],
    d: BELL_BASE,
  },
  {
    name: 'bell-off',
    category: 'chat',
    fr: 'Notifications coupées',
    en: 'Notifications muted',
    tags: ['dnd', 'silent', 'mute', 'occupé'],
    d: rooftopSlash(BELL_BASE, 3.2, 3.0, 20.8, 20.6, 2.0, 1.35),
    evenOdd: true,
  },
  {
    name: 'paperclip',
    category: 'chat',
    fr: 'Pièce jointe',
    en: 'Attach file',
    tags: ['file', 'upload', 'fichier', 'join'],
    // Exact open spiral paperclip ribbon (CW pills matching CW arcBands: zero winding notches)
    d: [
      pillCW(15.6, 6.2, 9.6, 12.2, 2.0),
      arcBand(11.0, 13.6, 2.0, 2.0, 45, 225),
      pillCW(12.4, 15.0, 19.2, 8.2, 2.0),
      arcBand(16.6, 5.6, 3.7, 2.0, -135, 45),
      pillCW(14.0, 3.0, 5.6, 11.4, 2.0),
      arcBand(9.5, 15.3, 5.5, 2.0, 45, 225),
      pillCW(13.4, 19.2, 20.6, 12.0, 2.0),
    ].join(''),
  },
  {
    name: 'image-plus',
    category: 'chat',
    fr: 'Importer une photo',
    en: 'Upload image',
    tags: ['avatar', 'photo', 'picture', 'gallery'],
    d: [
      // Solid rounded photo card with punched sun + crisp mountain cutout + floating top-right plus
      'M4.8 4.2H13.4A0.8 0.8 0 0 1 14.2 5.0V9.2A1.4 1.4 0 0 0 15.6 10.6H19.4A0.8 0.8 0 0 1 20.2 11.4V18.0A2.8 2.8 0 0 1 17.4 20.8H4.8A2.8 2.8 0 0 1 2.0 18.0V7.0A2.8 2.8 0 0 1 4.8 4.2Z',
      // Punched-out sun dot + crisp stylized mountain ridge
      circle(7.4, 9.2, 1.7),
      'M4.6 17.8L9.1 13.0L12.1 16.0L14.3 13.8L17.6 17.8Z',
      crossPlus(18.6, 5.4, 3.2, 1.9),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'file-text',
    category: 'chat',
    fr: 'Document',
    en: 'Document',
    tags: ['file', 'attachment', 'notes', 'text'],
    d: [
      // Solid page with crisp separated folded corner flap + two punched text bars
      'M6.2 2.4H12.8V8.0A1.6 1.6 0 0 0 14.4 9.6H19.8V19.0A2.6 2.6 0 0 1 17.2 21.6H6.2A2.6 2.6 0 0 1 3.6 19.0V5.0A2.6 2.6 0 0 1 6.2 2.4Z',
      'M14.6 2.6L19.6 7.6H15.2A0.6 0.6 0 0 1 14.6 7.0Z',
      rrect(7.2, 12.2, 9.0, 1.8, 0.9),
      rrect(7.2, 15.8, 6.2, 1.8, 0.9),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'hash',
    category: 'chat',
    fr: 'Salon',
    en: 'Room / Channel',
    tags: ['channel', 'room', 'salon', 'tag'],
    d: [
      bladeBar(3.6, 8.8, 20.4, 8.8, 2.2, 0.4),
      bladeBar(3.6, 15.2, 20.4, 15.2, 2.2, 0.4),
      bladeBar(10.3, 3.2, 7.9, 20.8, 2.2, 0.4),
      bladeBar(16.1, 3.2, 13.7, 20.8, 2.2, 0.4),
    ].join(''),
  },

]
