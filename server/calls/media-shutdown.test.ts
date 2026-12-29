import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMedia } from './media'
import { openStore } from '../place/store'

const dirs: string[] = []
const prevBin = process.env.ROOFTOP_MEDIA_BIN
const prevMedia = process.env.ROOFTOP_MEDIA
const prevUrl = process.env.ROOFTOP_MEDIA_URL

function makeFakeLivekit(dir: string): { bin: string; startsFile: string } {
  const startsFile = join(dir, 'starts.log')
  const bin = join(dir, 'fake-livekit.sh')
  writeFileSync(
    bin,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "livekit-server version 1.13.11"
  exit 0
fi
echo "$$" >> "${startsFile}"
trap 'echo "closed pipe" >&2; exit 0' TERM INT
while true; do sleep 0.1; done
`,
  )
  chmodSync(bin, 0o755)
  return { bin, startsFile }
}

async function waitFor<T>(fn: () => T | null | undefined, ms = 3000): Promise<T> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    const v = fn()
    if (v) return v
    await Bun.sleep(25)
  }
  throw new Error('timed out waiting for condition')
}

afterEach(() => {
  if (prevBin === undefined) delete process.env.ROOFTOP_MEDIA_BIN
  else process.env.ROOFTOP_MEDIA_BIN = prevBin
  if (prevMedia === undefined) delete process.env.ROOFTOP_MEDIA
  else process.env.ROOFTOP_MEDIA = prevMedia
  if (prevUrl === undefined) delete process.env.ROOFTOP_MEDIA_URL
  else process.env.ROOFTOP_MEDIA_URL = prevUrl
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('media planned shutdown', () => {
  test('prepareStop suppresses false-positive callsStopped alert and respawn when child receives SIGTERM during reboot countdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-shut-'))
    dirs.push(dir)
    const { bin, startsFile } = makeFakeLivekit(dir)
    process.env.ROOFTOP_MEDIA_BIN = bin
    delete process.env.ROOFTOP_MEDIA
    delete process.env.ROOFTOP_MEDIA_URL

    const store = openStore(dir)
    const alerts: string[] = []
    const media = startMedia({ data: dir, store, quiet: true, onUnexpectedStop: (s) => alerts.push(s) })
    try {
      const pid = await waitFor(() => {
        try { return Number(readFileSync(join(dir, 'media.pid'), 'utf8').trim()) || null } catch { return null }
      })
      expect(media.on).toBe(true)

      // Planned shutdown countdown starts: child still running, but if systemd sends SIGTERM to the cgroup
      // before stop() runs, media must neither alert Calls stopped nor respawn LiveKit.
      media.prepareStop?.()
      expect(media.on).toBe(true)
      process.kill(pid, 'SIGTERM')

      await Bun.sleep(300)
      expect(alerts).toEqual([])
      const starts = readFileSync(startsFile, 'utf8').trim().split('\n').filter(Boolean)
      expect(starts).toHaveLength(1)
    } finally {
      media.stop()
      store.close()
    }
  })

  test('unexpected child death without prepareStop still alerts callsStopped once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-crash-'))
    dirs.push(dir)
    const { bin } = makeFakeLivekit(dir)
    process.env.ROOFTOP_MEDIA_BIN = bin
    delete process.env.ROOFTOP_MEDIA
    delete process.env.ROOFTOP_MEDIA_URL

    const store = openStore(dir)
    const alerts: string[] = []
    const media = startMedia({ data: dir, store, quiet: true, onUnexpectedStop: (s) => alerts.push(s) })
    try {
      const pid = await waitFor(() => {
        try { return Number(readFileSync(join(dir, 'media.pid'), 'utf8').trim()) || null } catch { return null }
      })
      process.kill(pid, 'SIGTERM')
      await waitFor(() => (alerts.length > 0 ? true : null))
      expect(alerts.length).toBe(1)
    } finally {
      media.stop()
      store.close()
    }
  })

  test('stopped while it starts, it writes nothing and starts nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-early-'))
    dirs.push(dir)
    const { bin, startsFile } = makeFakeLivekit(dir)
    process.env.ROOFTOP_MEDIA_BIN = bin
    delete process.env.ROOFTOP_MEDIA
    delete process.env.ROOFTOP_MEDIA_URL

    const store = openStore(dir)
    startMedia({ data: dir, store, quiet: true }).stop()
    store.close()
    await Bun.sleep(300)
    expect(existsSync(join(dir, 'media.yaml'))).toBe(false)
    expect(existsSync(startsFile)).toBe(false)
  })

  test('external loopback LiveKit keeps /media client URL, proxies loopback target, and exposes external=true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-ext-'))
    dirs.push(dir)
    const prevUrl = process.env.ROOFTOP_MEDIA_URL
    const prevKey = process.env.ROOFTOP_MEDIA_KEY
    const prevSecret = process.env.ROOFTOP_MEDIA_SECRET
    const prevClient = process.env.ROOFTOP_MEDIA_CLIENT_URL
    process.env.ROOFTOP_MEDIA_URL = 'http://127.0.0.1:7880'
    process.env.ROOFTOP_MEDIA_KEY = 'rooftopkey'
    process.env.ROOFTOP_MEDIA_SECRET = 'supersecretvalue1234567890abcdef'
    delete process.env.ROOFTOP_MEDIA_CLIENT_URL
    delete process.env.ROOFTOP_MEDIA
    const store = openStore(dir)
    const media = startMedia({ data: dir, store, quiet: true })
    try {
      expect(media.on).toBe(true)
      expect(media.external).toBe(true)
      const pass = media.pass({ id: 'm1', name: 'Ayk' }, 'hub.r1')
      expect(pass?.url).toBe('/media')
      expect(pass?.token.split('.').length).toBe(3)
      expect(media.target('/rtc?access_token=abc')).toBe('ws://127.0.0.1:7880/rtc?access_token=abc')
    } finally {
      media.stop()
      store.close()
      if (prevUrl === undefined) delete process.env.ROOFTOP_MEDIA_URL
      else process.env.ROOFTOP_MEDIA_URL = prevUrl
      if (prevKey === undefined) delete process.env.ROOFTOP_MEDIA_KEY
      else process.env.ROOFTOP_MEDIA_KEY = prevKey
      if (prevSecret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET
      else process.env.ROOFTOP_MEDIA_SECRET = prevSecret
      if (prevClient === undefined) delete process.env.ROOFTOP_MEDIA_CLIENT_URL
      else process.env.ROOFTOP_MEDIA_CLIENT_URL = prevClient
    }
  })
})
