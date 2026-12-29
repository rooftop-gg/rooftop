/** Soft, short notification tones shared with the desktop app. */
import type { FileSound } from '../sounds'
import join from './neutral/join.mp3?inline'
import leave from './neutral/leave.mp3?inline'
import enter from './neutral/enter.mp3?inline'
import out from './neutral/out.mp3?inline'
import mute from './neutral/mute.mp3?inline'
import unmute from './neutral/unmute.mp3?inline'
import deafen from './neutral/deafen.mp3?inline'
import undeafen from './neutral/undeafen.mp3?inline'
import pttOn from './neutral/pttOn.mp3?inline'
import pttOff from './neutral/pttOff.mp3?inline'
import moved from './neutral/moved.mp3?inline'
import cut from './neutral/cut.mp3?inline'
import back from './neutral/back.mp3?inline'
import shareOn from './neutral/shareOn.mp3?inline'
import shareOff from './neutral/shareOff.mp3?inline'
import message from './neutral/message.mp3?inline'
import tick from './neutral/tick.mp3?inline'
import wizz from './neutral/wizz.mp3?inline'
import mention from './neutral/mention.mp3?inline'
import online from './neutral/online.mp3?inline'
import chat from './neutral/chat.mp3?inline'
import ring from './neutral/ring.mp3?inline'
import calling from './neutral/calling.mp3?inline'
import hangup from './neutral/hangup.mp3?inline'
import kick from './neutral/kick.mp3?inline'
import ban from './neutral/ban.mp3?inline'

export const FILES: Record<FileSound, string> = {
  join, leave, enter, out, mute, unmute, deafen, undeafen, pttOn, pttOff, moved, cut, back,
  shareOn, shareOff, message, tick, wizz, mention, online, chat, ring, calling, hangup, kick, ban,
  shareSwitch: moved,
}
