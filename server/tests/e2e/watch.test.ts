// Watching together and background radio: playlists, history, sync, locks, and swapping one for the other.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { openSteps } from '../../counts/steps'
import { start } from '../../host/start'
import { adminKey, folder, folders, pass, passKey, person } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('Watch Together: signed-in members can start on Hub and private rooms, leader can lock host-only, queue/seek/pause/muteOnJoin sync cleanly', async () => {
  // 1. Private server: any member can start, pause, seek, queue, skip; muteOnJoin persists on roomcfg
  const priv = start({ port: 0, data: folder(), quiet: true, media: false })
  try {
    const admin = await person(priv.port, 'Ada', { admin: adminKey(priv) })
    const wAdmin = await admin.next('welcome')
    const lounge = wAdmin.channels.find((c) => c.kind === 'voice')!.id
    const bob = await person(priv.port, 'Bob')
    await bob.next('welcome')

    // Admin enables muteOnJoin on Lounge
    admin.send({ t: 'roomcfg', channel: lounge, muteOnJoin: true })
    const chUpd = await bob.next('channels', (m) => m.channels.some((c) => c.id === lounge && c.muteOnJoin === true))
    expect(chUpd.channels.find((c) => c.id === lounge)?.muteOnJoin).toBe(true)

    // Bob (regular member) can start Watch Together on a private server (hostOnly defaults false)
    bob.send({ t: 'watch', channel: lounge, op: 'start', videoId: 'https://youtu.be/rFZHOHl-L8A' })
    const w1 = await admin.next('watch')
    expect(w1.channel).toBe(lounge)
    expect(w1.watch?.videoId).toBe('rFZHOHl-L8A')
    expect(w1.watch?.live).toBe(true)
    expect(w1.watch?.hostOnly).toBe(false)

    // Bob queues two regular videos; simultaneous viewer auto-advance (`next` with videoId) advances exactly ONCE
    bob.send({ t: 'watch', channel: lounge, op: 'queue_add', videoId: 'mIYzp5rcTvU', title: 'Piano', live: false })
    expect((await admin.next('watch')).watch?.queue.length).toBe(1)
    bob.send({ t: 'watch', channel: lounge, op: 'queue_add', videoId: '5yx6BWlEVcY', title: 'Chillhop', live: false })
    expect((await admin.next('watch')).watch?.queue.length).toBe(2)

    bob.send({ t: 'watch', channel: lounge, op: 'next', videoId: 'rFZHOHl-L8A' })
    admin.send({ t: 'watch', channel: lounge, op: 'next', videoId: 'rFZHOHl-L8A' })
    const wn = await admin.next('watch')
    expect(wn.watch?.videoId).toBe('mIYzp5rcTvU')
    expect(wn.watch?.queue.length).toBe(1)

    // Back-to-back identical videoId auto-advance also deduplicates cleanly
    bob.send({ t: 'watch', channel: lounge, op: 'queue_remove', itemId: wn.watch!.queue[0]!.id })
    expect((await admin.next('watch')).watch?.queue.length).toBe(0)
    bob.send({ t: 'watch', channel: lounge, op: 'queue_add', videoId: 'mIYzp5rcTvU', title: 'Piano Encore', live: false })
    expect((await admin.next('watch')).watch?.queue.length).toBe(1)
    bob.send({ t: 'watch', channel: lounge, op: 'next', videoId: 'mIYzp5rcTvU' })
    admin.send({ t: 'watch', channel: lounge, op: 'next', videoId: 'mIYzp5rcTvU' })
    const wnSame = await admin.next('watch')
    expect(wnSame.watch?.videoId).toBe('mIYzp5rcTvU')
    expect(wnSame.watch?.queue.length).toBe(0)

    bob.send({ t: 'watch', channel: lounge, op: 'seek', atMs: 42_000 })
    expect((await admin.next('watch')).watch?.atMs).toBe(42_000)
    bob.send({ t: 'watch', channel: lounge, op: 'pause', atMs: 45_000 })
    const wp = await admin.next('watch')
    expect(wp.watch?.playing).toBe(false)
    expect(wp.watch?.atMs).toBe(45_000)

    // Newcomer receives active watch state in welcome channels
    const zoe = await person(priv.port, 'Zoe')
    const wZoe = await zoe.next('welcome')
    expect(wZoe.channels.find((c) => c.id === lounge)?.watch?.videoId).toBe('mIYzp5rcTvU')

    // Admin locks policy to hostOnly -> Bob is now refused (including cross-feature Radio takeover), Admin can stop
    admin.send({ t: 'watch', channel: lounge, op: 'policy', hostOnly: true })
    expect((await bob.next('watch', (m) => m.watch?.hostOnly === true)).watch?.hostOnly).toBe(true)
    bob.send({ t: 'watch', channel: lounge, op: 'play' })
    expect((await bob.next('error')).code).toBe('forbidden')
    bob.send({ t: 'radio', channel: lounge, op: 'start', url: 'https://icecast.radiofrance.fr/fip-midfi.mp3' })
    expect((await bob.next('error')).code).toBe('forbidden')
    admin.send({ t: 'watch', channel: lounge, op: 'stop' })
    expect((await bob.next('watch', (m) => m.watch === null)).watch).toBeNull()

    admin.socket.close(); bob.socket.close(); zoe.socket.close()
  } finally {
    await priv.stop()
  }

  // 2. Shared public Hub: room creator leads their room; Watch Together defaults to hostOnly=false
  const hubDir = folder()
  const hub = start({ port: 0, data: hubDir, quiet: true, media: false, open: true, accountKey: passKey, places: 'test.rooftop.gg' })
  try {
    const owner = await person(hub.port, 'Alice', { account: await pass('a-watch-1', 'Alice') })
    await owner.next('welcome')
    const guest = await person(hub.port, 'Marc', { account: await pass('a-watch-2', 'Marc') })
    await guest.next('welcome')

    owner.send({ t: 'channel', op: 'create', name: 'Lofi Study', kind: 'voice', tag: 'music', muteOnJoin: true })
    const created = (await guest.next('channels', (m) => m.channels.some((c) => c.name === 'Lofi Study' && c.kind === 'voice'))).channels.find((c) => c.name === 'Lofi Study' && c.kind === 'voice')!
    expect(created.muteOnJoin).toBe(true)

    // Signed-in Hub member can start by default (hostOnly = false); leader can still lock hostOnly = true
    guest.send({ t: 'watch', channel: created.id, op: 'start', videoId: 'rFZHOHl-L8A' })
    const started = await owner.next('watch')
    expect(started.watch?.hostOnly).toBe(false)
    expect(started.watch?.videoId).toBe('rFZHOHl-L8A')
    // Consume the initial unlocked snapshot before testing the later unlock.
    await guest.next('watch', (m) => m.watch?.videoId === 'rFZHOHl-L8A' && m.watch.hostOnly === false)

    // Leader locks to host-only -> non-leader Marc is refused
    owner.send({ t: 'watch', channel: created.id, op: 'policy', hostOnly: true })
    expect((await guest.next('watch', (m) => m.watch?.hostOnly === true)).watch?.hostOnly).toBe(true)
    guest.send({ t: 'watch', channel: created.id, op: 'queue_add', videoId: '4xDzrJKXOOY' })
    expect((await guest.next('error')).code).toBe('forbidden')

    // Owner unlocks for everyone -> Marc can queue
    owner.send({ t: 'watch', channel: created.id, op: 'policy', hostOnly: false })
    expect((await guest.next('watch', (m) => m.watch?.hostOnly === false)).watch?.hostOnly).toBe(false)
    guest.send({ t: 'watch', channel: created.id, op: 'queue_add', videoId: '4xDzrJKXOOY' })
    expect((await owner.next('watch', (m) => (m.watch?.queue.length ?? 0) === 1)).watch?.queue.length).toBe(1)

    // Twitch live, VOD, and clip sync cleanly alongside YouTube in the same room & queue
    owner.send({ t: 'watch', channel: created.id, op: 'start', videoId: 'https://www.twitch.tv/Kamet0' })
    const twLive = await guest.next('watch', (m) => m.watch?.provider === 'twitch' && m.watch?.videoId === 'kamet0')
    expect(twLive.watch?.kind).toBe('live')
    expect(twLive.watch?.live).toBe(true)
    expect(twLive.watch?.title).toBe('Kamet0 · Twitch')

    // Twitch live rejects pause/play/seek transport ops
    owner.send({ t: 'watch', channel: created.id, op: 'pause' })
    expect((await owner.next('error')).code).toBe('bad')

    // Reserved Twitch paths are rejected
    owner.send({ t: 'watch', channel: created.id, op: 'start', provider: 'twitch', kind: 'live', videoId: 'directory' })
    expect((await owner.next('error')).code).toBe('bad')

    // Queue a Twitch VOD and advance via `next` preserving provider & kind
    guest.send({ t: 'watch', channel: created.id, op: 'queue_add', videoId: 'https://www.twitch.tv/videos/2184930211' })
    const queuedVod = await owner.next('watch', (m) => (m.watch?.queue.length ?? 0) === 2)
    expect(queuedVod.watch?.queue[1]?.provider).toBe('twitch')
    expect(queuedVod.watch?.queue[1]?.kind).toBe('vod')
    owner.send({ t: 'watch', channel: created.id, op: 'next' })
    await guest.next('watch', (m) => m.watch?.videoId === '4xDzrJKXOOY')
    owner.send({ t: 'watch', channel: created.id, op: 'next' })
    const playingVod = await guest.next('watch', (m) => m.watch?.videoId === '2184930211')
    expect(playingVod.watch?.provider).toBe('twitch')
    expect(playingVod.watch?.kind).toBe('vod')
    expect(playingVod.watch?.live).toBeUndefined()

    // Twitch VOD supports synchronized pause, seek, and play across viewers
    owner.send({ t: 'watch', channel: created.id, op: 'pause', atMs: 42_000 })
    const pausedVod = await guest.next('watch', (m) => m.watch?.videoId === '2184930211' && m.watch?.playing === false)
    expect(pausedVod.watch?.atMs).toBe(42_000)
    owner.send({ t: 'watch', channel: created.id, op: 'seek', atMs: 95_000 })
    const soughtVod = await guest.next('watch', (m) => m.watch?.videoId === '2184930211' && m.watch?.atMs === 95_000)
    expect(soughtVod.watch?.atMs).toBe(95_000)

    // Twitch clip starts cleanly and rejects pause/seek (clips iframe has no JS transport API)
    owner.send({ t: 'watch', channel: created.id, op: 'start', videoId: 'https://clips.twitch.tv/FancySlug-abc123' })
    const twClip = await guest.next('watch', (m) => m.watch?.provider === 'twitch' && m.watch?.kind === 'clip')
    expect(twClip.watch?.videoId).toBe('FancySlug-abc123')
    owner.send({ t: 'watch', channel: created.id, op: 'pause' })
    expect((await owner.next('error')).code).toBe('bad')
    owner.send({ t: 'watch', channel: created.id, op: 'seek', atMs: 5_000 })
    expect((await owner.next('error')).code).toBe('bad')

    // Stopping and starting via queue_add on an idle room also counts once
    owner.send({ t: 'watch', channel: created.id, op: 'stop' })
    expect((await guest.next('watch', (m) => m.watch === null)).watch).toBeNull()
    owner.send({ t: 'watch', channel: created.id, op: 'queue_add', videoId: '4xDzrJKXOOY' })
    expect((await guest.next('watch', (m) => m.watch?.videoId === '4xDzrJKXOOY')).watch?.videoId).toBe('4xDzrJKXOOY')

    // Accepted Watch Together starts are recorded anonymously in steps.db (youtube / twitch); rejected ones are not
    const steps = openSteps(join(hubDir, 'places'), true)
    try {
      const rep = steps.report()
      const watchBuckets = (rep.telemetry?.recent ?? []).filter((b) => b.event === 'feat_watch_start')
      const byDetail = Object.fromEntries(watchBuckets.map((b) => [b.detail, b.count]))
      expect(byDetail).toEqual({ youtube: 2, twitch: 2 })
      expect(JSON.stringify(rep.telemetry)).not.toContain('rFZHOHl-L8A')
      expect(JSON.stringify(rep.telemetry)).not.toContain('kamet0')
      expect(JSON.stringify(rep.telemetry)).not.toContain('FancySlug')
    } finally {
      steps.close()
    }

    owner.socket.close(); guest.socket.close()
  } finally {
    await hub.stop()
  }
})

test('Background Radio: direct HTTPS streams sync per room, reject unsafe URLs, respect Hub hostOnly, and cleanly swap with Watch Together', async () => {
  // 1. Private server: any member can start/switch/stop radio; mutual exclusivity with Watch Together
  const priv = start({ port: 0, data: folder(), quiet: true, media: false })
  try {
    const admin = await person(priv.port, 'Ada', { admin: adminKey(priv) })
    const wAdmin = await admin.next('welcome')
    const lounge = wAdmin.channels.find((c) => c.kind === 'voice')!.id
    const bob = await person(priv.port, 'Bob')
    await bob.next('welcome')

    // Reject cleartext HTTP, localhost, and YouTube URLs on radio
    bob.send({ t: 'radio', channel: lounge, op: 'start', url: 'http://127.0.0.1/stream.mp3' })
    expect((await bob.next('error')).code).toBe('bad')
    bob.send({ t: 'radio', channel: lounge, op: 'start', url: 'https://www.youtube.com/watch?v=rFZHOHl-L8A' })
    expect((await bob.next('error')).code).toBe('bad')

    // Bob starts a curated HTTPS radio station -> broadcasts cleanly
    bob.send({ t: 'radio', channel: lounge, op: 'start', url: 'https://play.streamafrica.net/lofiradio', presetId: 'lofi' })
    const r1 = await admin.next('radio')
    expect(r1.channel).toBe(lounge)
    expect(r1.radio?.presetId).toBe('lofi')
    expect(r1.radio?.title).toBe('Lofi Beats · 24/7')
    expect(r1.radio?.hostOnly).toBe(false)

    // Newcomer receives active radio in welcome channels
    const zoe = await person(priv.port, 'Zoe')
    const wZoe = await zoe.next('welcome')
    expect(wZoe.channels.find((c) => c.id === lounge)?.radio?.presetId).toBe('lofi')

    // Starting Watch Together stops active Radio cleanly (mutual exclusivity)
    bob.send({ t: 'watch', channel: lounge, op: 'start', videoId: 'rFZHOHl-L8A' })
    expect((await admin.next('radio', (m) => m.radio === null)).radio).toBeNull()
    expect((await admin.next('watch', (m) => m.watch?.videoId === 'rFZHOHl-L8A')).watch?.videoId).toBe('rFZHOHl-L8A')

    // Starting Radio stops active Watch Together cleanly
    bob.send({ t: 'radio', channel: lounge, op: 'start', url: 'https://icecast.radiofrance.fr/fipjazz-midfi.mp3' })
    expect((await admin.next('watch', (m) => m.watch === null)).watch).toBeNull()
    const r2 = await admin.next('radio', (m) => m.radio?.presetId === 'fip-jazz')
    expect(r2.radio?.title).toBe('FIP Jazz · Café')

    // Admin locks policy to hostOnly -> Bob refused (including cross-feature Watch takeover), Admin stops cleanly
    admin.send({ t: 'radio', channel: lounge, op: 'policy', hostOnly: true })
    expect((await bob.next('radio', (m) => m.radio?.hostOnly === true)).radio?.hostOnly).toBe(true)
    bob.send({ t: 'radio', channel: lounge, op: 'stop' })
    expect((await bob.next('error')).code).toBe('forbidden')
    bob.send({ t: 'watch', channel: lounge, op: 'start', videoId: 'rFZHOHl-L8A' })
    expect((await bob.next('error')).code).toBe('forbidden')
    bob.send({ t: 'watch', channel: lounge, op: 'queue_add', videoId: 'rFZHOHl-L8A' })
    expect((await bob.next('error')).code).toBe('forbidden')
    admin.send({ t: 'radio', channel: lounge, op: 'stop' })
    expect((await bob.next('radio', (m) => m.radio === null)).radio).toBeNull()

    admin.socket.close(); bob.socket.close(); zoe.socket.close()
  } finally {
    await priv.stop()
  }

  // 2. Shared public Hub: signed-in members can launch Radio by default; room owner can lock hostOnly=true
  const hub = start({ port: 0, data: folder(), quiet: true, media: false, open: true, accountKey: passKey })
  try {
    const owner = await person(hub.port, 'Alice', { account: await pass('a-radio-1', 'Alice') })
    await owner.next('welcome')
    const guest = await person(hub.port, 'Marc', { account: await pass('a-radio-2', 'Marc') })
    await guest.next('welcome')

    owner.send({ t: 'channel', op: 'create', name: 'FIP Lounge', kind: 'voice', tag: 'music', muteOnJoin: true })
    const created = (await guest.next('channels', (m) => m.channels.some((c) => c.name === 'FIP Lounge' && c.kind === 'voice'))).channels.find((c) => c.name === 'FIP Lounge' && c.kind === 'voice')!

    guest.send({ t: 'radio', channel: created.id, op: 'start', url: 'https://icecast.radiofrance.fr/fip-midfi.mp3' })
    const started = await owner.next('radio')
    expect(started.radio?.hostOnly).toBe(false)
    expect(started.radio?.presetId).toBe('fip')
    await guest.next('radio', (m) => m.radio?.presetId === 'fip' && m.radio.hostOnly === false)

    owner.send({ t: 'radio', channel: created.id, op: 'policy', hostOnly: true })
    expect((await guest.next('radio', (m) => m.radio?.hostOnly === true)).radio?.hostOnly).toBe(true)
    guest.send({ t: 'radio', channel: created.id, op: 'start', url: 'https://stream.nightride.fm/chillsynth.mp3' })
    expect((await guest.next('error')).code).toBe('forbidden')

    owner.send({ t: 'radio', channel: created.id, op: 'policy', hostOnly: false })
    expect((await guest.next('radio', (m) => m.radio?.hostOnly === false)).radio?.hostOnly).toBe(false)
    guest.send({ t: 'radio', channel: created.id, op: 'start', url: 'https://stream.nightride.fm/chillsynth.mp3' })
    expect((await owner.next('radio', (m) => m.radio?.presetId === 'chillsynth')).radio?.presetId).toBe('chillsynth')

    owner.socket.close(); guest.socket.close()
  } finally {
    await hub.stop()
  }
})
