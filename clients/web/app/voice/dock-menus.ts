/** The dock's menus: sound, microphone, headphones, camera, tools, and a stream tile. */
import type { CamQuality } from '../../runtime/voice/types'
import { SOUND_NAME_MAX } from '../../../../shared/soundbox'
import { type ClipSeconds } from '../../runtime/recorder'
import { icon } from '../../icons'
import { exitTileFullscreen, isTileFullscreen, toggleTileFullscreen } from './screens'
import { t } from '../../words'
import { $, coreState, kept, make, net, voice } from '../core'
import '../shell'
import {
  activeMediaContext, boardFor, boardMode, callsState, closeBoard, closeMenu, home, mayWizzCall, me, menu,
  openBoard, openSettingsAt, personOf, playHere, popoutStream, recorder, recUi, reportTelemetry,
  setEntranceSoundKey, settingsControlsState, setWatching, showNoticeToast, showPermissionBlockedToast,
  spaceMenuState, stopWatchingStream, streamerQualityItems, streamPopouts, talksHere, thumb, toggleCamera,
  toggleMicControl, togglePinCam, toggleSoundboxFav, tr, triggerDockWizz, triggerInstantClip, triggerSwitchShare,
  viewerQualityItems, wizzKey, wizzRests,
} from '../index'

/** Custom soundbox item menu: play, favorite, entrance sound, rename / change emoji, or delete. */
export function soundMenu(fileId: string, x: number, y: number, anchor?: Element | null): boolean {
  const mineSound = home.sounds.find((one) => one.file === fileId)
  if (!mineSound) return false
  const favKey = `file:${mineSound.file.toLowerCase()}`
  const isFav = callsState.soundboxFavs.includes(favKey)
  const isEntrance = callsState.entranceSoundKey === favKey
  menu.openAt(x, y, (box) => {
    box.append(
      menu.item({ icon: 'play', label: mineSound.name, run: () => playHere({ file: mineSound.file, name: mineSound.name }) }),
      menu.item({
        icon: 'star',
        label: isFav ? tr('Retirer des favoris', 'Remove from favorites') : tr('Ajouter aux favoris', 'Add to favorites'),
        run: () => toggleSoundboxFav(favKey),
      }),
      menu.item({
        icon: 'volume-2',
        label: isEntrance ? tr("Retirer du son d'entrée", 'Clear entrance sound') : tr("Définir comme son d'entrée", 'Set as entrance sound'),
        run: () => setEntranceSoundKey(isEntrance ? null : favKey),
      }),
      menu.sub({
        icon: 'pencil',
        label: t.soundEdit,
        title: t.soundEdit,
        build: (subBox) => {
          subBox.append(menu.form({
            label: t.soundNameLabel,
            value: mineSound.name,
            maxLength: SOUND_NAME_MAX,
            secondary: { label: t.soundEmojiLabel, value: mineSound.emoji ?? '🔊', maxLength: 8 },
            submitLabel: t.menuSave,
            onSubmit: (nextName, nextEmoji) => {
              const cleaned = nextName.trim()
              if (!cleaned) return
              home.keepSound(mineSound.file, cleaned, (nextEmoji ?? '').trim() || undefined)
            },
          }))
        },
      }),
      menu.sep(),
      menu.item({ icon: 'trash-2', label: t.soundRemove, danger: true, run: () => home.dropSound(fileId) }),
    )
  }, { tag: `sound:${fileId}`, anchor, ariaLabel: mineSound.name })
  return true
}

/** Dock quick menus (chevrons or right-click on mic/headset, right-click on camera, click on Tools). */
export function dockMicMenu(anchor: Element): void {
  const tag = 'dock:mic'
  if (menu.open && menu.tag === tag) { closeMenu(); return }
  const gen = ++spaceMenuState.dockDeviceMenuGen
  void voice.list().then((all) => {
    if (gen !== spaceMenuState.dockDeviceMenuGen) return
    menu.openFrom(anchor, (box) => {
      box.append(menu.section(t.groupMic))
      if (thumb && voice.settings.mode === 'voice' && voice.settings.pushToMute && (voice.channel || voice.call)) {
        const off = voice.muted || voice.listening || voice.deafened
        box.append(menu.item({ icon: off ? 'mic' : 'mic-off', label: off ? t.cbMicUnmute : t.cbMicMute, run: toggleMicControl }))
      }
      box.append(menu.item({ icon: 'mic', label: t.systemDefault, checked: voice.devices.input === '', run: () => void voice.choose('input', '') }))
      for (const dev of all.input) {
        box.append(menu.item({ icon: 'mic', label: dev.label || dev.deviceId.slice(0, 12), checked: voice.devices.input === dev.deviceId, run: () => void voice.choose('input', dev.deviceId) }))
      }
      box.append(
        menu.section(t.toTalk),
        menu.item({ icon: 'audio-lines', label: t.freeVoice, checked: voice.settings.mode === 'voice', run: () => void voice.setSettings({ mode: 'voice' }) }),
        menu.item({ icon: 'keyboard', label: thumb ? t.holdButton : t.pushToTalk, checked: voice.settings.mode === 'ptt', run: () => { void voice.setSettings({ mode: 'ptt' }) } }),
        menu.sep(),
        menu.item({
          icon: 'audio-lines',
          label: t.groupNoise,
          hint: t.noiseCancelHint,
          checked: voice.settings.noise === 'ai',
          run: () => void voice.setSettings({ noise: voice.settings.noise === 'ai' ? 'browser' : 'ai' }),
        }),
      )
      box.append(
        menu.sep(),
        menu.item({ icon: 'settings', label: t.settings, run: () => openSettingsAt('voice') }),
      )
    }, { tag, preferAbove: true, ariaLabel: t.groupMic })
  })
}

export function dockHeadMenu(anchor: Element): void {
  const tag = 'dock:head'
  if (menu.open && menu.tag === tag) { closeMenu(); return }
  const gen = ++spaceMenuState.dockDeviceMenuGen
  void voice.list().then((all) => {
    if (gen !== spaceMenuState.dockDeviceMenuGen) return
    menu.openFrom(anchor, (box) => {
      box.append(
        menu.section(t.groupHear),
        menu.slider({
          icon: 'volume-2',
          label: t.voicesVolume,
          min: 0,
          max: 100,
          value: Math.round(voice.settings.volume * 100),
          onInput: (v) => void voice.setSettings({ volume: v / 100 }),
        }),
      )
      if (voice.canChooseOutput) {
        box.append(menu.section(t.output))
        box.append(menu.item({ icon: 'headphones', label: t.systemDefault, checked: voice.devices.output === '', run: () => void voice.choose('output', '') }))
        for (const dev of all.output) {
          box.append(menu.item({ icon: 'headphones', label: dev.label || dev.deviceId.slice(0, 12), checked: voice.devices.output === dev.deviceId, run: () => void voice.choose('output', dev.deviceId) }))
        }
      }
      box.append(menu.sep(), menu.item({ icon: 'settings', label: t.settings, run: () => openSettingsAt('voice') }))
    }, { tag, preferAbove: true, ariaLabel: t.groupHear })
  })
}

export function dockCamMenu(anchor: Element): void {
  const tag = 'dock:cam'
  if (menu.open && menu.tag === tag) { closeMenu(); return }
  const gen = ++spaceMenuState.dockDeviceMenuGen
  void voice.list().then((all) => {
    if (gen !== spaceMenuState.dockDeviceMenuGen) return
    menu.openFrom(anchor, (box) => {
      box.append(menu.section(t.camGroup))
      // Quick Camera Preview: live feed when cam is on or user toggles preview inside popover.
      const previewWrap = make('div', 'menu-cam-preview')
      const previewVid = make('video', `menu-cam-preview-vid${voice.settings.camMirror ? ' mirrored' : ''}`) as HTMLVideoElement
      previewVid.muted = true
      previewVid.playsInline = true
      previewVid.autoplay = true
      const previewBadge = make('span', 'menu-cam-preview-badge', voice.camera ? 'LIVE' : t.camPreview)
      previewWrap.append(previewVid, previewBadge)
      const syncPreviewBox = () => {
        if (voice.camera) {
          const liveEl = voice.line.me ? voice.cams.get(voice.line.me) : undefined
          const liveStream = liveEl?.srcObject instanceof MediaStream ? liveEl.srcObject : null
          previewWrap.hidden = !liveStream
          previewWrap.classList.toggle('is-live', true)
          previewBadge.textContent = 'LIVE'
          if (liveStream && previewVid.srcObject !== liveStream) {
            previewVid.srcObject = liveStream
            void previewVid.play().catch(() => undefined)
          }
          previewVid.classList.toggle('mirrored', voice.settings.camMirror && voice.facing === 'user')
          return
        }
        previewWrap.hidden = !coreState.dockCamPreviewOn
        previewWrap.classList.toggle('is-live', false)
        previewBadge.textContent = t.camPreview
        previewVid.classList.toggle('mirrored', voice.settings.camMirror)
        if (coreState.dockCamPreviewOn) {
          void voice.previewCamera(true).then((stream) => {
            if (!previewVid.isConnected || !coreState.dockCamPreviewOn) return
            if (stream) {
              previewVid.srcObject = stream
              void previewVid.play().catch(() => undefined)
            }
          }).catch(() => {
            coreState.dockCamPreviewOn = false
            previewWrap.hidden = true
            showPermissionBlockedToast('camera')
          })
        } else {
          previewVid.srcObject = null
        }
      }
      box.append(previewWrap)
      syncPreviewBox()
      if (!voice.camera) {
        const prevBtn = menu.item({
          icon: coreState.dockCamPreviewOn ? 'eye-off' : 'eye',
          label: coreState.dockCamPreviewOn ? t.camTestStop : t.camPreview,
          checked: coreState.dockCamPreviewOn,
          keepOpen: true,
          run: () => {
            coreState.dockCamPreviewOn = !coreState.dockCamPreviewOn
            if (!coreState.dockCamPreviewOn && !settingsControlsState.camTesting) void voice.previewCamera(false)
            const icoEl = prevBtn.querySelector('.mi-ico')
            if (icoEl) icoEl.innerHTML = icon(coreState.dockCamPreviewOn ? 'eye-off' : 'eye')
            const lblEl = prevBtn.querySelector('.mi-lbl')
            if (lblEl) lblEl.textContent = coreState.dockCamPreviewOn ? t.camTestStop : t.camPreview
            prevBtn.setAttribute('aria-checked', String(coreState.dockCamPreviewOn))
            syncPreviewBox()
            menu.reposition()
          },
        })
        box.append(prevBtn)
      }
      box.append(
        menu.item({ icon: voice.camera ? 'video-off' : 'video', label: voice.camera ? t.camOff : t.camOn, run: () => void toggleCamera() }),
      )
      if (voice.camera) {
        box.append(menu.item({ icon: 'refresh-cw', label: t.camFlip, run: () => void voice.flipCamera() }))
      }
      box.append(menu.item({
        icon: 'flip-horizontal',
        label: t.camMirror,
        checked: voice.settings.camMirror,
        keepOpen: coreState.dockCamPreviewOn,
        run: () => {
          void voice.setSettings({ camMirror: !voice.settings.camMirror }).then(() => {
            previewVid.classList.toggle('mirrored', voice.settings.camMirror)
          })
        },
      }))
      box.append(menu.item({
        icon: 'sparkles',
        label: t.camBgBlur,
        checked: !!voice.settings.camBgBlur,
        run: () => void voice.setSettings({ camBgBlur: !voice.settings.camBgBlur }),
      }))
      if (all.camera.length) {
        box.append(menu.section(t.camDevice))
        box.append(menu.item({
          icon: 'video',
          label: t.systemDefault,
          checked: voice.devices.camera === '',
          keepOpen: coreState.dockCamPreviewOn,
          run: () => void voice.choose('camera', '').then(() => { if (coreState.dockCamPreviewOn) syncPreviewBox() }),
        }))
        for (const dev of all.camera) {
          box.append(menu.item({
            icon: 'video',
            label: dev.label || dev.deviceId.slice(0, 12),
            checked: voice.devices.camera === dev.deviceId,
            keepOpen: coreState.dockCamPreviewOn,
            run: () => void voice.choose('camera', dev.deviceId).then(() => { if (coreState.dockCamPreviewOn) syncPreviewBox() }),
          }))
        }
      }
      box.append(
        menu.section(t.camQuality),
        ...([['360', t.camQuality360], ['720', t.camQuality720], ['1080', t.camQuality1080]] as [CamQuality, string][]).map(([q, lbl]) =>
          menu.item({ label: lbl, checked: voice.settings.camQuality === q, run: () => void voice.setSettings({ camQuality: q }) }),
        ),
      )
    }, { tag, preferAbove: true, ariaLabel: t.camGroup })
  })
}

export function dockToolsMenu(anchor: Element): void {
  const tag = 'dock:tools'
  if (menu.open && menu.tag === tag) { closeMenu(); return }
  const inActiveCall = !!(voice.channel || voice.call)
  if (!inActiveCall) return
  const st = recorder.state
  const sources = voice.recordingSources()
  const hasAnyVideo = sources.screens.size > 0 || sources.cams.size > 0
  const myName = me()?.name ?? kept.get('rooftop.name') ?? 'Rooftop'
  const canSoundbox = !!(voice.channel && talksHere())
  const canWizz = mayWizzCall()
  const wizzResting = Date.now() < (wizzRests.get(wizzKey()) ?? 0)

  menu.openFrom(anchor, (box) => {
    if (canSoundbox || canWizz) {
      box.append(menu.section(t.dockTools))
      if (canSoundbox) {
        box.append(menu.item({
          icon: 'music',
          label: t.soundbox,
          checked: boardMode === 'sound' && !boardFor,
          dataset: { act: 'tools-soundbox' },
          run: () => {
            if (boardMode === 'sound' && !boardFor) closeBoard()
            else openBoard('sound', 0, $('#docktools'))
          },
        }))
      }
      if (canWizz) {
        box.append(menu.item({
          icon: 'zap',
          label: t.wizzSend,
          disabled: wizzResting,
          dataset: { act: 'tools-wizz' },
          run: () => triggerDockWizz(),
        }))
      }
    }

    if (st.supported) {
      box.append(menu.section(t.recMenu))
      if (st.recording) {
        box.append(
          menu.item({
            icon: 'square',
            label: t.recStop,
            danger: true,
            dataset: { act: 'tools-rec' },
            run: () => void recorder.stopRecording().then((saved) => { if (saved) recUi.showSaved(saved) }),
          }),
          menu.item({
            icon: st.paused ? 'play' : 'pause',
            label: st.paused ? t.recResume : t.recPause,
            dataset: { act: 'tools-rec-pause' },
            run: () => { if (st.paused) recorder.resumeRecording(); else recorder.pauseRecording() },
          }),
        )
      } else {
        box.append(
          menu.item({
            icon: 'circle-dot',
            label: t.recStart,
            badge: hasAnyVideo ? t.recWithVideo : t.recNoVideo,
            dataset: { act: 'tools-rec' },
            run: () => { reportTelemetry('feat_recording', voice.call ? 'dm' : 'room'); void recorder.startRecording({ context: activeMediaContext(), withVideo: hasAnyVideo, meName: myName }) },
          }),
        )
      }
      if (st.clipArmed) {
        box.append(menu.item({
          icon: 'scissors',
          label: t.clipNow,
          shortcut: thumb ? undefined : 'Ctrl+Shift+C',
          badge: st.clipReadySec > 0 ? `${st.clipReadySec}s` : undefined,
          dataset: { act: 'tools-clip' },
          run: () => void triggerInstantClip(),
        }))
      }
      const optsSub = menu.sub({
        icon: 'sliders',
        label: tr("Options d'enregistrement & clips", 'Recording & clip options'),
        badge: t.clipSec(st.clipWindowSec),
        build: (subBox) => {
          if (!st.recording) {
            subBox.append(
              menu.item({
                icon: hasAnyVideo ? 'music' : 'video',
                label: hasAnyVideo ? `${t.recStart} (${t.recNoVideo})` : `${t.recStart} (${t.recWithVideo})`,
                dataset: { act: 'tools-rec-alt' },
                run: () => { reportTelemetry('feat_recording', voice.call ? 'dm' : 'room'); void recorder.startRecording({ context: activeMediaContext(), withVideo: !hasAnyVideo, meName: myName }) },
              }),
              menu.sep(),
            )
          }
          if (!thumb) {
            subBox.append(menu.item({
              icon: 'film',
              label: tr('Clips vidéo (tampon local)', 'Video clips (local buffer)'),
              checked: st.videoClipsEnabled,
              dataset: { act: 'tools-video-clips' },
              run: () => { recorder.setVideoClipsEnabled(!st.videoClipsEnabled) },
            }))
          }
          subBox.append(
            menu.item({
              icon: 'clock',
              label: t.clipBufferOn,
              hint: t.clipBufferAbout,
              checked: st.clipArmed,
              dataset: { act: 'tools-clip-buffer' },
              run: () => {
                const next = !st.clipArmed
                recorder.setClipArmed(next)
                if (next) showNoticeToast(t.clipArmed)
              },
            }),
            menu.section(t.clipWindow),
            ...([15, 30, 60] as ClipSeconds[]).map((sec) => menu.item({
              label: t.clipSec(sec),
              checked: st.clipWindowSec === sec,
              run: () => recorder.setClipWindow(sec),
            })),
            menu.sep(),
            menu.item({
              icon: 'mic',
              label: tr('Autoriser ma voix dans les enregistrements et clips', 'Allow my voice in recordings and clips'),
              checked: voice.allowVoiceInClips,
              dataset: { act: 'tools-clip-consent' },
              run: () => voice.setAllowVoiceInClips(!voice.allowVoiceInClips),
            }),
          )
        },
      })
      optsSub.dataset.act = 'tools-rec-options'
      box.append(
        menu.item({
          icon: 'film',
          label: t.clipLibrary,
          dataset: { act: 'tools-clip-library' },
          run: () => void recUi.openLibrary(),
        }),
        optsSub,
      )
    }

  }, { tag, preferAbove: true, ariaLabel: t.dockTools })
}

/** Stream or pinned camera tile context menu (works even in Fullscreen via Top Layer popover!). */
export function streamTileMenu(tile: HTMLElement, x: number, y: number): boolean {
  const id = tile.dataset.id
  if (!id) return false
  const isCam = tile.dataset.kind === 'cam'
  const mine = id === voice.line.me
  const whoName = voice.call ? personOf(id).name : net.members.get(id)?.name ?? ''
  menu.openAt(x, y, (box) => {
    const now = tile.dataset.now
    if (now) box.append(menu.note(now, 'menuhead'))
    else if (whoName) box.append(menu.note(whoName, 'menuhead'))
    if (isCam) {
      if (mine) {
        box.append(
          menu.item({ icon: 'refresh-cw', label: t.camFlip, run: () => void voice.flipCamera() }),
          menu.item({ icon: 'flip-horizontal', label: t.camMirror, checked: voice.settings.camMirror, run: () => void voice.setSettings({ camMirror: !voice.settings.camMirror }) }),
          menu.item({ icon: 'sparkles', label: t.camBgBlur, checked: !!voice.settings.camBgBlur, run: () => void voice.setSettings({ camBgBlur: !voice.settings.camBgBlur }) }),
        )
      }
      box.append(menu.item({
        icon: isTileFullscreen(tile) ? 'minimize-2' : 'maximize-2',
        label: isTileFullscreen(tile) ? t.fullScreenLeave : t.fullScreen,
        run: () => { if (tile) toggleTileFullscreen(tile); else exitTileFullscreen() },
      }))
      box.append(menu.item({ icon: 'minimize-2', label: t.camUnpin, run: () => togglePinCam(id) }))
      if (mine) box.append(menu.sep(), menu.item({ icon: 'video-off', label: t.camOff, danger: true, run: () => void toggleCamera() }))
      return
    }
    const buildPopoutItems = (): HTMLElement[] => {
      if (thumb) return []
      const items: HTMLElement[] = [
        streamPopouts.has(id)
          ? menu.item({ icon: 'app-window', label: t.streamRedock, run: () => streamPopouts.redock(id) })
          : menu.item({ icon: 'external-link', label: t.streamPopout, run: () => popoutStream(id) }),
      ]
      const videoEl = voice.screens.get(id) ?? null
      if (videoEl && document.pictureInPictureEnabled) {
        const pip = streamPopouts.inPip(id)
        items.push(menu.item({
          icon: 'picture-in-picture-2',
          label: pip ? t.streamPipExit : t.streamPip,
          run: () => void streamPopouts.togglePip(id, videoEl),
        }))
      }
      return items
    }
    if (mine) {
      box.append(
        menu.item({ icon: 'app-window', label: t.shareSwitch, run: () => triggerSwitchShare() }),
        ...streamerQualityItems(),
        menu.sep(),
        ...buildPopoutItems(),
        menu.item({ icon: isTileFullscreen(tile) ? 'minimize-2' : 'maximize-2', label: isTileFullscreen(tile) ? t.fullScreenLeave : t.fullScreen, run: () => { if (tile) toggleTileFullscreen(tile); else exitTileFullscreen() } }),
        ...(recorder.state.clipArmed ? [menu.item({ icon: 'scissors', label: t.clipNow, run: () => void triggerInstantClip() })] : []),
        menu.item({ icon: 'eye-off', label: t.hidePreview, run: () => setWatching(id) }),
        menu.item({ icon: 'screen-share-off', label: t.unshare, danger: true, run: () => { exitTileFullscreen(); voice.unshare() } }),
      )
    } else {
      box.append(...viewerQualityItems(id))
      if (voice.screenSound(id)) {
        const heard = voice.listenTo(id)
        box.append(
          menu.section(t.menuAudio),
          menu.item({ icon: heard.screenMuted ? 'volume-2' : 'volume-x', label: heard.screenMuted ? t.screenSoundOn : t.screenSoundOff, run: () => voice.setListen(id, { ...voice.listenTo(id), screenMuted: !heard.screenMuted }) }),
          menu.slider({ icon: 'sliders', label: t.screenVolume, min: 0, max: 200, value: Math.round((heard.screenVolume ?? 1) * 100), onInput: (v) => voice.setListen(id, { ...voice.listenTo(id), screenVolume: v / 100 }) }),
        )
      }
      box.append(
        menu.sep(),
        ...buildPopoutItems(),
        menu.item({ icon: isTileFullscreen(tile) ? 'minimize-2' : 'maximize-2', label: isTileFullscreen(tile) ? t.fullScreenLeave : t.fullScreen, run: () => { if (tile) toggleTileFullscreen(tile); else exitTileFullscreen() } }),
        ...(recorder.state.clipArmed ? [menu.item({ icon: 'scissors', label: t.clipNow, run: () => void triggerInstantClip() })] : []),
        menu.item({ icon: 'screen-share-off', label: t.stopWatching, run: () => { exitTileFullscreen(); stopWatchingStream(id) } }),
      )
    }
  }, { tag: `stream:${id}`, dataset: { quality: id }, ariaLabel: whoName || t.screenQuality })
  return true
}
