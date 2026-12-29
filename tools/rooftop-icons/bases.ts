/** Silhouettes several icons share (a microphone, headphones, a screen, a bell, a person…), each with its on and off twin. */

import { arcBand, circle, poly, rrect } from './geometry'

// ---- Reusable Rooftop Core Silhouettes (so paired icons stay 100% consistent) ----

export const MIC_BASE = [
  // Sculpted studio mic capsule with subtle acoustic slit cutout
  rrect(8.5, 2.2, 7, 11.4, 3.5),
  rrect(10.3, 5.2, 3.4, 1.15, 0.55),
  rrect(10.3, 7.6, 3.4, 1.15, 0.55),
  // Smooth cradle arc + single non-overlapping T-stand (zero evenodd pinhole)
  arcBand(12, 10.6, 6.2, 2.0, 6, 174),
  'M10.95 17.72A7.2 7.2 0 0 0 13.05 17.72V19.75H15.5A1.05 1.05 0 0 1 15.5 21.85H8.5A1.05 1.05 0 0 1 8.5 19.75H10.95Z',
].join('')

export const HEADPHONES_BASE = [
  // Plush headband arc
  arcBand(12, 12.2, 8.2, 2.2, 188, 352),
  // Sculpted over-ear cushions with soft acoustic notch
  rrect(2.6, 12.2, 4.7, 8.2, 2.3),
  rrect(16.7, 12.2, 4.7, 8.2, 2.3),
  // Inner acoustic highlight cutouts
  rrect(4.2, 14.5, 1.3, 3.6, 0.65),
  rrect(18.5, 14.5, 1.3, 3.6, 0.65),
].join('')

export const SPEAKER_BODY = [
  // Sculpted speaker cone with rounded heel
  'M3.2 9.2A1.8 1.8 0 0 1 5 7.4H7.6L12.1 3.7A1.1 1.1 0 0 1 13.9 4.55V19.45A1.1 1.1 0 0 1 12.1 20.3L7.6 16.6H5A1.8 1.8 0 0 1 3.2 14.8Z',
].join('')

export const VIDEO_BASE = [
  // Solid squircle camera body with lens dot cutout + tapered blade lens cone
  rrect(2.2, 5.6, 13.4, 12.8, 3.0),
  circle(7.4, 12, 2.1),
  'M16.8 9.6L20.9 6.9A1.1 1.1 0 0 1 22.6 7.8V16.2A1.1 1.1 0 0 1 20.9 17.1L16.8 14.4Z',
].join('')

export const MONITOR_STAND = 'M10.8 16.4H13.2V19.0H15.8A1.1 1.1 0 0 1 15.8 21.2H8.2A1.1 1.1 0 0 1 8.2 19.0H10.8Z'

export const SCREEN_SHARE_BASE = [
  // Solid monitor with punched-out diagonal launch blade arrow
  rrect(2.2, 3.4, 19.6, 13.2, 2.8),
  // Punched-out arrow inside screen
  poly([[9.3, 12.9], [13.5, 8.7], [10.6, 8.7], [10.6, 6.7], [16.9, 6.7], [16.9, 13.0], [14.9, 13.0], [14.9, 10.1], [10.7, 14.3]]),
  MONITOR_STAND,
].join('')

export const BELL_BASE = [
  // Sculpted smooth bell dome + flared rim + clapper
  'M12 2.4A1.2 1.2 0 0 1 13.2 3.6V4.1A6.2 6.2 0 0 1 18.2 10.2V14.3L19.7 16.1A1.2 1.2 0 0 1 18.8 18.1H5.2A1.2 1.2 0 0 1 4.3 16.1L5.8 14.3V10.2A6.2 6.2 0 0 1 10.8 4.1V3.6A1.2 1.2 0 0 1 12 2.4Z',
  // Clapper below
  'M9.4 19.4H14.6A2.6 2.6 0 0 1 9.4 19.4Z',
].join('')

export const EYE_BASE = [
  // Smooth almond eye + pupil ring cutout
  'M1.9 12C3.8 7.5 7.6 5.0 12 5.0C16.4 5.0 20.2 7.5 22.1 12C20.2 16.5 16.4 19.0 12 19.0C7.6 19.0 3.8 16.5 1.9 12Z',
  circle(12, 12, 4.1),
  circle(12, 12, 1.95),
].join('')

export const PIN_BASE = [
  // Sculpted thumbtack head, neck, flange & tapered needle
  rrect(7.2, 2.6, 9.6, 3.0, 1.5),
  'M8.6 6.0H15.4L16.4 11.4L18.4 13.1A1.1 1.1 0 0 1 17.7 15.0H6.3A1.1 1.1 0 0 1 5.6 13.1L7.6 11.4Z',
  'M10.9 15.2H13.1L12.35 21.4A0.35 0.35 0 0 1 11.65 21.4Z',
].join('')

export const USER_BASE = [
  circle(12, 7.2, 4.1),
  'M4.2 19.4C4.2 15.6 7.5 13.2 12 13.2C16.5 13.2 19.8 15.6 19.8 19.4A1.8 1.8 0 0 1 18 21.2H6A1.8 1.8 0 0 1 4.2 19.4Z',
].join('')

export const USER_LEFT = [
  circle(9.2, 7.4, 3.7),
  'M2.4 19.3C2.4 15.8 5.2 13.6 9.2 13.6C13.2 13.6 16.0 15.8 16.0 19.3A1.7 1.7 0 0 1 14.3 21.0H4.1A1.7 1.7 0 0 1 2.4 19.3Z',
].join('')

export const SMILE_FACE = [
  circle(12, 12, 9.6),
  circle(8.7, 9.8, 1.35),
  circle(15.3, 9.8, 1.35),
  arcBand(12, 11.4, 4.7, 1.8, 28, 152),
].join('')
