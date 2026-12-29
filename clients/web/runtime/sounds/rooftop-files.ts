/** Rooftop Night-Lounge sound pack: lazy-loaded only when the user picks the Rooftop pack. */
import type { FileSound } from '../sounds'
import join from './rooftop/join.mp3?inline'
import leave from './rooftop/leave.mp3?inline'
import enter from './rooftop/enter.mp3?inline'
import out from './rooftop/out.mp3?inline'
import mute from './rooftop/mute.mp3?inline'
import unmute from './rooftop/unmute.mp3?inline'
import deafen from './rooftop/deafen.mp3?inline'
import undeafen from './rooftop/undeafen.mp3?inline'
import pttOn from './rooftop/pttOn.mp3?inline'
import pttOff from './rooftop/pttOff.mp3?inline'
import moved from './rooftop/moved.mp3?inline'
import cut from './rooftop/cut.mp3?inline'
import back from './rooftop/back.mp3?inline'
import shareOn from './rooftop/shareOn.mp3?inline'
import shareOff from './rooftop/shareOff.mp3?inline'
import message from './rooftop/message.mp3?inline'
import tick from './rooftop/tick.mp3?inline'
import wizz from './rooftop/wizz.mp3?inline'
import mention from './rooftop/mention.mp3?inline'
import online from './rooftop/online.mp3?inline'
import chat from './rooftop/chat.mp3?inline'
import ring from './rooftop/ring.mp3?inline'
import calling from './rooftop/calling.mp3?inline'
import hangup from './rooftop/hangup.mp3?inline'
import kick from './rooftop/kick.mp3?inline'
import ban from './rooftop/ban.mp3?inline'

export const FILES: Record<FileSound, string> = {
  join, leave, enter, out, mute, unmute, deafen, undeafen, pttOn, pttOff, moved, cut, back,
  shareOn, shareOff, message, tick, wizz, mention, online, chat, ring, calling, hangup, kick, ban,
  shareSwitch: moved,
}
