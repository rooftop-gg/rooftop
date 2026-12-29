/** Actions and files icons. */

import type { IconMeta } from './types'
import { circle, pill, rooftopSlash, rrect, strokePath } from './geometry'
import { PIN_BASE } from './bases'

export const ACTIONS_ICONS: IconMeta[] = [
  {
    name: 'copy',
    category: 'actions',
    fr: 'Copier',
    en: 'Copy',
    tags: ['clipboard', 'duplicate', 'copier'],
    d: [
      rrect(8.4, 8.4, 12.8, 12.8, 2.6),
      'M5.4 2.8H13.6A2.4 2.4 0 0 1 16.0 5.2V6.4H9.4A3.0 3.0 0 0 0 6.4 9.4V16.0H5.2A2.4 2.4 0 0 1 2.8 13.6V5.4A2.6 2.6 0 0 1 5.4 2.8Z',
    ].join(''),
  },
  {
    name: 'link',
    category: 'actions',
    fr: 'Lien d’invitation',
    en: 'Invite link',
    tags: ['url', 'invite', 'share', 'lien'],
    d: [
      // Tight interlocking diagonal chain capsules + center bridge
      'M10.4 16.4L8.6 18.2A3.7 3.7 0 1 1 3.4 13.0L6.6 9.8A3.7 3.7 0 0 1 11.8 9.8L10.3 11.3A1.5 1.5 0 0 0 8.1 11.3L4.9 14.5A1.5 1.5 0 1 0 7.1 16.7L8.9 14.9Z',
      'M13.6 7.6L15.4 5.8A3.7 3.7 0 1 1 20.6 11.0L17.4 14.2A3.7 3.7 0 0 1 12.2 14.2L13.7 12.7A1.5 1.5 0 0 0 15.9 12.7L19.1 9.5A1.5 1.5 0 1 0 16.9 7.3L15.1 9.1Z',
      pill(8.8, 15.2, 15.2, 8.8, 2.2),
    ].join(''),
  },
  {
    name: 'download',
    category: 'actions',
    fr: 'Télécharger',
    en: 'Download',
    tags: ['save', 'export', 'install', 'telecharger'],
    d: [
      pill(12, 3.4, 12, 15.2, 2.4),
      strokePath([[7.2, 10.6], [12.0, 15.4], [16.8, 10.6]], 2.4),
      'M3.4 15.4A1.2 1.2 0 0 1 5.8 15.4V18.2H18.2V15.4A1.2 1.2 0 0 1 20.6 15.4V18.2A2.4 2.4 0 0 1 18.2 20.6H5.8A2.4 2.4 0 0 1 3.4 18.2Z',
    ].join(''),
  },
  {
    name: 'folder-open',
    category: 'actions',
    fr: 'Dossier',
    en: 'Open folder',
    tags: ['files', 'clips', 'storage', 'dossier'],
    d: [
      'M4.4 4.2H9.2A2.0 2.0 0 0 1 10.8 5.0L12.0 6.6H18.4A2.2 2.2 0 0 1 20.6 8.8V9.8H6.6A2.6 2.6 0 0 0 4.2 11.5L2.4 15.8V6.4A2.2 2.2 0 0 1 4.4 4.2Z',
      'M5.6 11.4H20.4A1.5 1.5 0 0 1 21.8 13.3L19.8 18.6A2.2 2.2 0 0 1 17.7 20.0H4.3A1.5 1.5 0 0 1 2.9 18.1L4.6 12.6A1.5 1.5 0 0 1 5.6 11.4Z',
    ].join(''),
  },
  {
    name: 'pencil',
    category: 'actions',
    fr: 'Modifier',
    en: 'Edit',
    tags: ['rename', 'write', 'editer', 'modifier'],
    d: [
      // Sculpted pen body + separated eraser cap with crisp Rooftop diagonal gap
      'M3.2 20.8L4.4 15.4L14.4 5.4L18.6 9.6L8.6 19.6Z',
      'M15.8 4.0L17.4 2.4A1.8 1.8 0 0 1 20.0 2.4L21.6 4.0A1.8 1.8 0 0 1 21.6 6.6L20.0 8.2Z',
    ].join(''),
  },
  {
    name: 'trash-2',
    category: 'actions',
    fr: 'Supprimer',
    en: 'Delete',
    tags: ['remove', 'bin', 'corbeille', 'supprimer'],
    d: [
      // Sculpted lid + handle
      rrect(8.6, 2.4, 6.8, 2.2, 1.0),
      rrect(3.4, 5.2, 17.2, 2.4, 1.2),
      // Tapered bin body with twin punched slots
      'M5.4 9.0H18.6L17.6 19.4A2.4 2.4 0 0 1 15.2 21.6H8.8A2.4 2.4 0 0 1 6.4 19.4Z',
      rrect(9.0, 11.6, 1.8, 6.8, 0.9),
      rrect(13.2, 11.6, 1.8, 6.8, 0.9),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'pin',
    category: 'actions',
    fr: 'Épingler',
    en: 'Pin',
    tags: ['favorite', 'top', 'salon', 'epingler'],
    d: PIN_BASE,
  },
  {
    name: 'pin-off',
    category: 'actions',
    fr: 'Désépingler',
    en: 'Unpin',
    tags: ['unpin', 'remove', 'desepingler'],
    d: rooftopSlash(PIN_BASE, 3.2, 3.2, 20.8, 20.8, 2.0, 1.35),
    evenOdd: true,
  },
  {
    name: 'bar-chart',
    category: 'actions',
    fr: 'Statistiques',
    en: 'Stats',
    tags: ['stats', 'chart', 'metrics', 'poll', 'graphique'],
    d: [
      rrect(3.4, 13.2, 5.6, 7.6, 1.2),
      rrect(9.2, 4.2, 5.6, 16.6, 1.2),
      rrect(15.0, 9.2, 5.6, 11.6, 1.2),
    ].join(''),
  },
  {
    name: 'rocket',
    category: 'actions',
    fr: 'Déploiement',
    en: 'Deploy',
    tags: ['deploy', 'release', 'launch', 'ship', 'fusee'],
    d: [
      // Sculpted diagonal rocket hull + punched circular porthole
      'M20.6 3.4C15.8 3.6 11.4 5.9 8.2 9.4L6.8 11.0L13.0 17.2L14.6 15.8C18.1 12.6 20.4 8.2 20.6 3.4Z',
      circle(14.5, 9.5, 1.85),
      // Twin separated aerodynamic fins + exhaust flame drop
      'M6.6 8.8L3.4 9.6A1.0 1.0 0 0 0 2.9 11.2L5.2 13.5L7.6 10.6Z',
      'M15.2 17.4L14.4 20.6A1.0 1.0 0 0 1 12.8 21.1L10.5 18.8L13.4 16.4Z',
      'M7.2 14.0L9.8 16.6C8.2 18.8 5.6 19.8 3.6 20.4C4.2 18.4 5.2 15.8 7.2 14.0Z',
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'server',
    category: 'settings',
    fr: 'Serveur',
    en: 'Server',
    tags: ['server', 'backend', 'infra', 'deploy', 'serveur'],
    d: [
      rrect(2.8, 3.6, 18.4, 7.2, 2.2),
      circle(6.4, 7.2, 1.25),
      rrect(10.6, 6.3, 7.2, 1.8, 0.9),
      rrect(2.8, 13.2, 18.4, 7.2, 2.2),
      circle(6.4, 16.8, 1.25),
      rrect(10.6, 15.9, 7.2, 1.8, 0.9),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'package',
    category: 'actions',
    fr: 'Paquet / Build',
    en: 'Package',
    tags: ['package', 'build', 'addon', 'bundle', 'box'],
    d: [
      // Three sculpted isometric faces separated by crisp Rooftop Blade seams
      'M11.2 2.8Q12 2.35 12.8 2.8L20.1 6.7L12 10.8L3.9 6.7Z',
      'M3.0 8.2L11.1 12.3V21.1L4.0 17.5Q3.0 17.0 3.0 15.9Z',
      'M21.0 8.2L12.9 12.3V21.1L20.0 17.5Q21.0 17.0 21.0 15.9Z',
    ].join(''),
  },
  {
    name: 'terminal',
    category: 'settings',
    fr: 'Terminal / CI',
    en: 'Terminal',
    tags: ['terminal', 'cli', 'ci', 'code', 'build'],
    d: [
      rrect(2.4, 3.8, 19.2, 16.4, 3.2),
      'M6.2 9.3L9.5 12.0L6.2 14.7L7.5 16.1L12.3 12.0L7.5 7.9Z',
      rrect(12.8, 14.3, 5.2, 1.9, 0.95),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'git-commit',
    category: 'actions',
    fr: 'Commit',
    en: 'Commit',
    tags: ['git', 'commit', 'sha', 'version', 'deploy'],
    d: [
      'M3.6 10.8H7.56A4.6 4.6 0 0 1 16.44 10.8H20.4A1.2 1.2 0 0 1 20.4 13.2H16.44A4.6 4.6 0 0 1 7.56 13.2H3.6A1.2 1.2 0 0 1 3.6 10.8Z',
      circle(12, 12, 2.1),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'circle',
    category: 'actions',
    fr: 'En attente',
    en: 'Pending',
    tags: ['circle', 'pending', 'step', 'status'],
    d: [
      circle(12, 12, 8.6),
      circle(12, 12, 5.8),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'tag',
    category: 'actions',
    fr: 'Étiquette / Tag',
    en: 'Tag',
    tags: ['tag', 'label', 'category', 'filter', 'etiquette'],
    d: [
      'M4.8 2.8H11.2A2.4 2.4 0 0 1 12.9 3.5L20.5 11.1A2.2 2.2 0 0 1 20.5 14.2L14.2 20.5A2.2 2.2 0 0 1 11.1 20.5L3.5 12.9A2.4 2.4 0 0 1 2.8 11.2V4.8A2.0 2.0 0 0 1 4.8 2.8Z',
      circle(7.8, 7.8, 1.65),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'bug',
    category: 'actions',
    fr: 'Bug',
    en: 'Bug',
    tags: ['bug', 'issue', 'error', 'fix', 'anomalie'],
    d: [
      // Head dome with twin antennae (zero overlap with split wing shells below)
      'M8.5 7.2C8.5 5.1 10.1 3.8 12.0 3.8C13.9 3.8 15.5 5.1 15.5 7.2Z',
      'M8.9 4.5L7.1 2.5A0.85 0.85 0 0 1 8.4 1.4L10.1 3.4Z',
      'M15.1 4.5L16.9 2.5A0.85 0.85 0 0 0 15.6 1.4L13.9 3.4Z',
      // Left & right sculpted wing shells separated by a crisp 1.4u Rooftop Blade seam
      'M11.3 8.6H7.6A2.2 2.2 0 0 0 5.4 10.8V14.4C5.4 18.1 7.9 20.8 11.3 21.2Z',
      'M12.7 8.6H16.4A2.2 2.2 0 0 1 18.6 10.8V14.4C18.6 18.1 16.1 20.8 12.7 21.2Z',
      // 6 crisp side legs flush against shell exterior
      rrect(2.4, 9.2, 2.6, 1.7, 0.85),
      rrect(19.0, 9.2, 2.6, 1.7, 0.85),
      rrect(2.0, 13.0, 3.0, 1.7, 0.85),
      rrect(19.0, 13.0, 3.0, 1.7, 0.85),
      rrect(2.8, 16.8, 2.8, 1.7, 0.85),
      rrect(18.4, 16.8, 2.8, 1.7, 0.85),
    ].join(''),
  },
  {
    name: 'crown',
    category: 'actions',
    fr: 'Couronne',
    en: 'Crown',
    tags: ['crown', 'owner', 'chef', 'propriétaire'],
    d: 'M3.2 6.6A0.95 0.95 0 0 1 4.8 5.9L8.3 9.2L11.1 4.3A1.05 1.05 0 0 1 12.9 4.3L15.7 9.2L19.2 5.9A0.95 0.95 0 0 1 20.8 6.6L19.4 15.4H4.6Z' + rrect(4.4, 17.0, 15.2, 2.9, 1.3),
  },
  {
    name: 'undo',
    category: 'actions',
    fr: 'Annuler le dernier geste',
    en: 'Undo',
    tags: ['undo', 'back', 'annuler', 'revenir'],
    d: 'M9.8 3.7V7.0H14.5A6.25 6.25 0 0 1 14.5 19.5H8.6A1.45 1.45 0 0 1 8.6 16.6H14.5A3.35 3.35 0 0 0 14.5 9.9H9.8V13.2A0.85 0.85 0 0 1 8.4 13.8L3.2 9.2A0.98 0.98 0 0 1 3.2 7.7L8.4 3.1A0.85 0.85 0 0 1 9.8 3.7Z',
  },
]
