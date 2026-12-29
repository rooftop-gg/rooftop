/** Every sound's file, carried in the app: loaded by sounds.ts, never imported at the start (it would weigh on the first screen). */
import type { FileSound } from '../sounds'
import join from './join.mp3?inline'
import leave from './leave.mp3?inline'
import enter from './enter.mp3?inline'
import out from './out.mp3?inline'
import mute from './mute.mp3?inline'
import unmute from './unmute.mp3?inline'
import deafen from './deafen.mp3?inline'
import undeafen from './undeafen.mp3?inline'
import pttOn from './pttOn.mp3?inline'
import pttOff from './pttOff.mp3?inline'
import moved from './moved.mp3?inline'
import cut from './cut.mp3?inline'
import back from './back.mp3?inline'
import shareOn from './shareOn.mp3?inline'
import shareOff from './shareOff.mp3?inline'
import message from './message.mp3?inline'
import tick from './tick.mp3?inline'
import wizz from './wizz.mp3?inline'
import mention from './mention.mp3?inline'
import online from './online.mp3?inline'
import chat from './chat.mp3?inline'
import ring from './ring.mp3?inline'
import calling from './calling.mp3?inline'
import hangup from './hangup.mp3?inline'
import kick from './kick.mp3?inline'
import ban from './ban.mp3?inline'

export const FILES: Record<FileSound, string> = {
  join, leave, enter, out, mute, unmute, deafen, undeafen, pttOn, pttOff, moved, cut, back,
  shareOn, shareOff, message, tick, wizz, mention, online, chat, ring, calling, hangup, kick, ban,
  shareSwitch: moved,
}
