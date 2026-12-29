/** Voice and audio icons. */

import type { IconMeta } from './types'
import { HEADPHONES_BASE, MIC_BASE, SPEAKER_BODY } from './bases'
import { arcBand, bladeBar, circle, rooftopSlash, rrect } from './geometry'


export const VOICE_ICONS: IconMeta[] = [
  {
    name: 'mic',
    category: 'voice',
    fr: 'Micro',
    en: 'Microphone',
    tags: ['voice', 'audio', 'talk', 'vocal', 'parler'],
    d: MIC_BASE,
    evenOdd: true,
  },
  {
    name: 'mic-off',
    category: 'voice',
    fr: 'Micro coupé',
    en: 'Mic muted',
    tags: ['mute', 'muet', 'voice', 'audio', 'silence'],
    d: rooftopSlash(MIC_BASE, 3.2, 3.2, 20.8, 20.8, 2.0, 1.35),
    evenOdd: true,
  },
  {
    name: 'headphones',
    category: 'voice',
    fr: 'Casque',
    en: 'Headphones',
    tags: ['audio', 'listen', 'ecoute', 'son'],
    d: HEADPHONES_BASE,
    evenOdd: true,
  },
  {
    name: 'headphone-off',
    category: 'voice',
    fr: 'Casque coupé',
    en: 'Deafened',
    tags: ['deafen', 'sourd', 'audio', 'mute'],
    d: rooftopSlash(HEADPHONES_BASE, 3.0, 3.0, 21.0, 21.0, 2.0, 1.35),
    evenOdd: true,
  },
  {
    name: 'volume-2',
    category: 'voice',
    fr: 'Volume',
    en: 'Volume',
    tags: ['speaker', 'sound', 'son', 'audio', 'haut-parleur'],
    d: [
      SPEAKER_BODY,
      arcBand(14.0, 12, 3.4, 1.85, -44, 44),
      arcBand(14.0, 12, 6.7, 1.85, -48, 48),
    ].join(''),
  },
  {
    name: 'volume-x',
    category: 'voice',
    fr: 'Son coupé',
    en: 'Volume muted',
    tags: ['mute', 'silent', 'muet', 'audio'],
    d: [
      SPEAKER_BODY,
      bladeBar(16.1, 9.2, 21.3, 14.8, 2.0, 0.45),
      bladeBar(21.3, 9.2, 16.1, 14.8, 2.0, 0.45),
    ].join(''),
  },
  {
    name: 'audio-lines',
    category: 'voice',
    fr: 'Voix active',
    en: 'Voice lines',
    tags: ['voice', 'equalizer', 'bars', 'vocal', 'live'],
    d: [
      // Signature Rooftop Blade pitched acoustic equalizer bars (echoing #39 R-Blade angle)
      'M2.6 10.4L4.9 9.5V14.5L2.6 15.4Z',
      'M6.6 6.8L9.0 5.8V18.2L6.6 19.2Z',
      'M10.8 3.2L13.2 2.2V20.8L10.8 21.8Z',
      'M15.0 6.4L17.4 5.4V17.6L15.0 18.6Z',
      'M19.1 9.8L21.4 8.9V14.1L19.1 15.0Z',
    ].join(''),
  },
  {
    name: 'phone',
    category: 'voice',
    fr: 'Appeler',
    en: 'Call',
    tags: ['call', 'ring', 'appel', 'voice'],
    d: 'M6.6 2.8H9.2A1.6 1.6 0 0 1 10.8 4.2L11.3 7.5A1.6 1.6 0 0 1 10.3 9.2L8.7 9.9A11.4 11.4 0 0 0 14.1 15.3L14.8 13.7A1.6 1.6 0 0 1 16.5 12.7L19.8 13.2A1.6 1.6 0 0 1 21.2 14.8V17.4A3.4 3.4 0 0 1 17.5 20.8C9.8 20.3 3.7 14.2 3.2 6.5A3.4 3.4 0 0 1 6.6 2.8Z',
  },
  {
    name: 'hang-up',
    category: 'voice',
    fr: 'Raccrocher',
    en: 'Hang up',
    tags: ['leave', 'end', 'call', 'quitter'],
    d: 'M2.7 13.6C5.1 9.9 8.4 8.3 12 8.3C15.6 8.3 18.9 9.9 21.3 13.6A1.7 1.7 0 0 1 20.9 15.8L18.6 17.4A1.6 1.6 0 0 1 16.4 17.0L14.8 15.0A1.3 1.3 0 0 1 14.9 13.3C14.0 12.9 13.0 12.7 12 12.7C11.0 12.7 10.0 12.9 9.1 13.3A1.3 1.3 0 0 1 9.2 15.0L7.6 17.0A1.6 1.6 0 0 1 5.4 17.4L3.1 15.8A1.7 1.7 0 0 1 2.7 13.6Z',
  },
  {
    name: 'music',
    category: 'voice',
    fr: 'Musique',
    en: 'Music',
    tags: ['sound', 'note', 'audio', 'soundbox'],
    // Single continuous outer contour beamed eighth-notes: zero overlapping subpaths, sleek tilted oval noteheads
    d: 'M9.4 4.8L18.8 3.1A1.2 1.2 0 0 1 20.2 4.3V15.7C20.2 17.6 18.6 19.0 16.5 19.0C14.7 19.0 13.4 17.9 13.4 16.4C13.4 14.8 14.8 13.6 16.8 13.6C17.3 13.6 17.8 13.7 18.2 13.9V7.5L10.3 9.0V17.4C10.3 19.3 8.7 20.7 6.6 20.7C4.8 20.7 3.5 19.6 3.5 18.1C3.5 16.5 4.9 15.3 6.9 15.3C7.4 15.3 7.9 15.4 8.3 15.6V6.0A1.2 1.2 0 0 1 9.4 4.8Z',
  },
  {
    name: 'play',
    category: 'voice',
    fr: 'Lire',
    en: 'Play',
    tags: ['start', 'preview', 'audio', 'video'],
    d: 'M6.2 4.5A1.6 1.6 0 0 1 8.6 3.1L19.6 10.6A1.6 1.6 0 0 1 19.6 13.4L8.6 20.9A1.6 1.6 0 0 1 6.2 19.5Z',
  },
  {
    name: 'pause',
    category: 'voice',
    fr: 'Pause',
    en: 'Pause',
    tags: ['hold', 'record', 'audio', 'video'],
    d: [rrect(5.4, 3.8, 4.8, 16.4, 1.8), rrect(13.8, 3.8, 4.8, 16.4, 1.8)].join(''),
  },
  {
    name: 'circle-dot',
    category: 'voice',
    fr: 'Enregistrer',
    en: 'Record',
    tags: ['rec', 'capture', 'audio', 'clip'],
    d: [circle(12, 12, 9.6), circle(12, 12, 6.9), circle(12, 12, 3.6)].join(''),
    evenOdd: true,
  },

]
