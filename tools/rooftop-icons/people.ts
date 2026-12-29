/** People and moderation icons. */

import type { IconMeta } from './types'
import { EYE_BASE, USER_BASE, USER_LEFT } from './bases'
import { bladeBar, circle, crossPlus, pill, rooftopSlash, rrect } from './geometry'

export const PEOPLE_ICONS: IconMeta[] = [
  {
    name: 'user',
    category: 'people',
    fr: 'Profil',
    en: 'Profile',
    tags: ['account', 'person', 'me', 'profil'],
    d: USER_BASE,
  },
  {
    name: 'users',
    category: 'people',
    fr: 'Amis / Groupe',
    en: 'Friends / Group',
    tags: ['group', 'team', 'friends', 'amis'],
    d: [
      USER_LEFT,
      circle(16.3, 8.2, 2.9),
      'M16.4 13.8C19.5 14.1 21.6 16.0 21.6 19.0A1.6 1.6 0 0 1 20.0 20.6H17.3C17.6 19.7 17.7 18.8 17.7 18.0C17.7 16.3 17.2 14.9 16.4 13.8Z',
    ].join(''),
  },
  {
    name: 'user-plus',
    category: 'people',
    fr: 'Ajouter un ami',
    en: 'Add friend',
    tags: ['invite', 'friend', 'add', 'ami'],
    d: [
      USER_LEFT,
      crossPlus(19.0, 10.6, 3.1, 1.9),
    ].join(''),
  },
  {
    name: 'user-minus',
    category: 'people',
    fr: 'Retirer un ami',
    en: 'Remove friend',
    tags: ['remove', 'kick', 'friend'],
    d: [
      USER_LEFT,
      pill(16.0, 10.7, 22.0, 10.7, 2.2),
    ].join(''),
  },
  {
    name: 'user-x',
    category: 'people',
    fr: 'Expulser',
    en: 'Kick / Block user',
    tags: ['kick', 'ban', 'remove', 'moderation'],
    d: [
      USER_LEFT,
      bladeBar(16.4, 8.2, 21.6, 13.4, 2.0, 0.45),
      bladeBar(21.6, 8.2, 16.4, 13.4, 2.0, 0.45),
    ].join(''),
  },
  {
    name: 'shield',
    category: 'people',
    fr: 'Modération / Sécurité',
    en: 'Shield / Security',
    tags: ['mod', 'safe', 'security', 'securite'],
    d: [
      'M12 2.4L19.8 5.4A1.2 1.2 0 0 1 20.6 6.5V11.8C20.6 16.8 16.9 20.1 12.5 21.6A1.5 1.5 0 0 1 11.5 21.6C7.1 20.1 3.4 16.8 3.4 11.8V6.5A1.2 1.2 0 0 1 4.2 5.4Z',
      // Subtle signature diagonal blade highlight cut
      bladeBar(9.2, 14.0, 15.2, 9.8, 1.5, 0.45),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'lock',
    category: 'people',
    fr: 'Privé / Verrouillé',
    en: 'Locked / Private',
    tags: ['private', 'security', 'account', 'cadenas'],
    d: [
      // Continuous non-overlapping U-shackle ending cleanly at y=10.4 (zero evenodd notch)
      'M6.5 10.4V8.4A5.5 5.5 0 0 1 17.5 8.4V10.4H15.3V8.4A3.3 3.3 0 0 0 8.7 8.4V10.4Z',
      rrect(4.2, 10.4, 15.6, 10.8, 2.8),
      // Classic sculpted keyhole cutout
      circle(12, 14.8, 1.55),
      rrect(11.15, 15.8, 1.7, 2.4, 0.7),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'unlock',
    category: 'people',
    fr: 'Public / Ouvert',
    en: 'Unlocked',
    tags: ['open', 'public', 'room'],
    d: [
      'M6.5 10.4V8.4A5.5 5.5 0 0 1 16.9 5.9L14.9 6.9A3.3 3.3 0 0 0 8.7 8.4V10.4Z',
      rrect(4.2, 10.4, 15.6, 10.8, 2.8),
      circle(12, 14.8, 1.55),
      rrect(11.15, 15.8, 1.7, 2.4, 0.7),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'ban',
    category: 'people',
    fr: 'Bloquer / Bannir',
    en: 'Block / Ban',
    tags: ['block', 'forbid', 'moderation', 'interdit'],
    d: [
      circle(12, 12, 9.6),
      circle(12, 12, 7.0),
      // Slash fits cleanly inside the inner circle radius (zero evenodd crossover!)
      bladeBar(7.0, 7.0, 17.0, 17.0, 2.3, 0.25),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'flag',
    category: 'people',
    fr: 'Signaler',
    en: 'Report',
    tags: ['report', 'moderation', 'signaler'],
    d: [
      pill(5.2, 3.2, 5.2, 20.8, 2.2),
      'M7.4 4.0C10.0 2.8 13.6 5.2 19.6 3.8A1.0 1.0 0 0 1 20.8 4.8V13.6A1.1 1.1 0 0 1 19.9 14.7C14.0 16.0 10.2 13.6 7.4 14.8Z',
    ].join(''),
  },
  {
    name: 'eye',
    category: 'people',
    fr: 'Lire / Regarder',
    en: 'Peek / Watch',
    tags: ['peek', 'watch', 'read', 'lire', 'regarder'],
    d: EYE_BASE,
    evenOdd: true,
  },
  {
    name: 'eye-off',
    category: 'people',
    fr: 'Masquer',
    en: 'Hide',
    tags: ['hidden', 'mask', 'private', 'masquer'],
    d: rooftopSlash(EYE_BASE, 3.0, 3.0, 21.0, 21.0, 2.0, 1.35),
    evenOdd: true,
  },

]
