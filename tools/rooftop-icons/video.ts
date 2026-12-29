/** Video and screen icons. */

import type { IconMeta } from './types'
import { MONITOR_STAND, SCREEN_SHARE_BASE, VIDEO_BASE } from './bases'
import { circle, poly, rooftopSlash, rrect } from './geometry'

export const VIDEO_ICONS: IconMeta[] = [
  {
    name: 'video',
    category: 'video',
    fr: 'Caméra',
    en: 'Camera',
    tags: ['cam', 'video', 'stream', 'webcam'],
    d: VIDEO_BASE,
    evenOdd: true,
  },
  {
    name: 'video-off',
    category: 'video',
    fr: 'Caméra coupée',
    en: 'Camera off',
    tags: ['cam', 'mute', 'video'],
    d: rooftopSlash(VIDEO_BASE, 3.0, 3.2, 21.0, 20.8, 2.0, 1.35),
    evenOdd: true,
  },
  {
    name: 'screen-share',
    category: 'video',
    fr: 'Partager l’écran',
    en: 'Screen share',
    tags: ['stream', 'live', '1080p', 'ecran'],
    d: SCREEN_SHARE_BASE,
    evenOdd: true,
  },
  {
    name: 'screen-share-off',
    category: 'video',
    fr: 'Arrêter le partage',
    en: 'Stop sharing',
    tags: ['stream', 'screen', 'stop'],
    d: rooftopSlash(SCREEN_SHARE_BASE, 3.0, 3.0, 21.0, 21.0, 2.0, 1.35),
    evenOdd: true,
  },
  {
    name: 'monitor',
    category: 'video',
    fr: 'Écran / Bureau',
    en: 'Monitor / Desktop',
    tags: ['desktop', 'display', 'pc', 'appareil'],
    d: [
      rrect(2.2, 3.4, 19.6, 13.2, 2.8),
      rrect(4.7, 5.9, 14.6, 8.2, 1.2),
      MONITOR_STAND,
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'app-window',
    category: 'video',
    fr: 'Fenêtre d’appli',
    en: 'App window',
    tags: ['window', 'capture', 'fenetre', 'screen'],
    d: [
      rrect(2.2, 3.6, 19.6, 16.8, 2.8),
      rrect(4.5, 9.0, 15.0, 9.1, 1.2),
      circle(5.8, 6.4, 0.95),
      circle(8.9, 6.4, 0.95),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'picture-in-picture-2',
    category: 'video',
    fr: 'Fenêtre flottante',
    en: 'Picture in picture',
    tags: ['pip', 'mini', 'overlay', 'stream'],
    d: [
      // Outer display frame cut open at bottom-right for crisp floating PiP card
      'M4.8 4.0H19.2A2.6 2.6 0 0 1 21.8 6.6V10.6H19.4V6.6A0.2 0.2 0 0 0 19.2 6.4H4.8A0.2 0.2 0 0 0 4.6 6.6V15.4A0.2 0.2 0 0 0 4.8 15.6H9.6V18.0H4.8A2.6 2.6 0 0 1 2.2 15.4V6.6A2.6 2.6 0 0 1 4.8 4.0Z',
      rrect(11.6, 12.2, 10.2, 7.6, 2.0),
    ].join(''),
  },
  {
    name: 'film',
    category: 'video',
    fr: 'Bibliothèque clips',
    en: 'Clips / Film',
    tags: ['clip', 'video', 'recording', 'media'],
    d: [
      rrect(2.4, 3.4, 19.2, 17.2, 2.6),
      // Sprocket cutouts left & right + center frame
      rrect(4.4, 5.4, 2.2, 2.2, 0.5),
      rrect(4.4, 10.9, 2.2, 2.2, 0.5),
      rrect(4.4, 16.4, 2.2, 2.2, 0.5),
      rrect(17.4, 5.4, 2.2, 2.2, 0.5),
      rrect(17.4, 10.9, 2.2, 2.2, 0.5),
      rrect(17.4, 16.4, 2.2, 2.2, 0.5),
      rrect(8.4, 5.4, 7.2, 5.5, 0.8),
      rrect(8.4, 13.1, 7.2, 5.5, 0.8),
    ].join(''),
    evenOdd: true,
  },
  {
    name: 'flip-horizontal',
    category: 'video',
    fr: 'Miroir caméra',
    en: 'Mirror camera',
    tags: ['mirror', 'flip', 'cam'],
    d: [
      'M3.0 6.8A1.4 1.4 0 0 1 5.3 5.7L9.8 9.6V14.4L5.3 18.3A1.4 1.4 0 0 1 3.0 17.2Z',
      'M21.0 6.8A1.4 1.4 0 0 0 18.7 5.7L14.2 9.6V14.4L18.7 18.3A1.4 1.4 0 0 0 21.0 17.2Z',
      rrect(11.1, 2.6, 1.8, 3.6, 0.9),
      rrect(11.1, 8.2, 1.8, 3.6, 0.9),
      rrect(11.1, 13.8, 1.8, 3.6, 0.9),
      rrect(11.1, 19.2, 1.8, 2.4, 0.9),
    ].join(''),
  },
  {
    name: 'scissors',
    category: 'video',
    fr: 'Découper un clip',
    en: 'Trim / Clip',
    tags: ['clip', 'cut', 'trim', 'couper'],
    d: [
      circle(6.2, 6.4, 3.3), circle(6.2, 6.4, 1.45),
      circle(6.2, 17.6, 3.3), circle(6.2, 17.6, 1.45),
      // Single continuous non-overlapping X-blades polygon + crisp circular pivot pin
      poly([
        [9.0, 7.6], [13.2, 10.9], [19.4, 5.1], [20.9, 6.6],
        [14.9, 12.0], [20.9, 17.4], [19.4, 18.9], [13.2, 13.1],
        [9.0, 16.4], [7.8, 14.9], [11.4, 12.0], [7.8, 9.1],
      ]),
      circle(13.2, 12.0, 0.9),
    ].join(''),
    evenOdd: true,
  },

]
