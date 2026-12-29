/** The soundbox's own sounds, carried in the app: loaded by soundbox.ts, never imported at the start. */
import type { Starter } from '../../../../../shared/soundbox'
import airhorn from './airhorn.mp3?inline'
import rimshot from './rimshot.mp3?inline'
import applause from './applause.mp3?inline'
import laugh from './laugh.mp3?inline'
import trombone from './trombone.mp3?inline'
import boo from './boo.mp3?inline'
import crickets from './crickets.mp3?inline'
import levelup from './levelup.mp3?inline'

export const FILES: Record<Starter, string> = {
  airhorn,
  rimshot,
  applause,
  laugh,
  trombone,
  boo,
  crickets,
  levelup,
}
