/**
 * Hardened server-side video poster extractor.
 *
 * Extracts a single <=720px JPEG frame from an uploaded video buffer inside a resource-capped,
 * secret-free, offline (`-protocol_whitelist file`) `ffmpeg` subprocess with an explicit input
 * demuxer derived from the verified container MIME type. Clients then render the poster through
 * their standard pure-Rust / browser image decoder so incoming chat videos never invoke a local
 * C video decoder 0-click on members' machines.
 */
import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripImageMetadata } from '../../shared/image-meta'
import { pictureType } from './kinds'

export interface VideoPoster {
  bytes: Uint8Array
  type: 'image/jpeg'
  width: number
  height: number
}

const MAX_CONCURRENT = 2
const MAX_QUEUED = 8
const TIMEOUT_MS = 5_000
const MAX_POSTER_BYTES = 512 * 1024
const PRLIMIT_AS_BYTES = 1_500_000_000
const PRLIMIT_CPU_SECS = 6
const PRLIMIT_NOFILE = 64

let activeJobs = 0
const waiters: Array<() => void> = []

function acquireSlot(): Promise<(() => void) | null> {
  if (activeJobs < MAX_CONCURRENT) {
    activeJobs += 1
    let released = false
    return Promise.resolve(() => {
      if (released) return
      released = true
      activeJobs = Math.max(0, activeJobs - 1)
      const next = waiters.shift()
      if (next) next()
    })
  }
  if (waiters.length >= MAX_QUEUED) return Promise.resolve(null)
  return new Promise((resolve) => {
    waiters.push(() => {
      activeJobs += 1
      let released = false
      resolve(() => {
        if (released) return
        released = true
        activeJobs = Math.max(0, activeJobs - 1)
        const next = waiters.shift()
        if (next) next()
      })
    })
  })
}

let cachedTools: { ffmpeg: string | null; prlimit: string | null } | null = null

function resolveTools(): { ffmpeg: string | null; prlimit: string | null } {
  if (cachedTools) return cachedTools
  const ffmpeg = Bun.which('ffmpeg')
  const prlimit = process.platform === 'linux' ? Bun.which('prlimit') : null
  cachedTools = { ffmpeg, prlimit }
  return cachedTools
}

function demuxerArgsForMime(mime: string): string[] | null {
  const clean = (mime || '').split(';')[0]!.trim().toLowerCase()
  if (clean === 'video/mp4' || clean === 'video/quicktime') return ['-f', 'mov', '-enable_drefs', '0']
  if (clean === 'video/webm') return ['-f', 'matroska']
  if (clean === 'video/ogg') return ['-f', 'ogg']
  return null
}

/** Parse JPEG SOF marker dimensions from verified JPEG bytes without external decoders. */
export function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { width: 0, height: 0 }
  let off = 2
  while (off + 4 <= bytes.length) {
    if (bytes[off] !== 0xff) {
      off += 1
      continue
    }
    while (off < bytes.length && bytes[off] === 0xff) off += 1
    if (off >= bytes.length) break
    const marker = bytes[off]!
    off += 1
    if (marker === 0xd8 || marker === 0x01) continue
    if (marker === 0xd9 || marker === 0xda) break
    if (off + 2 > bytes.length) break
    const segLen = (bytes[off]! << 8) | bytes[off + 1]!
    if (segLen < 2 || off + segLen > bytes.length) break
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    if (isSof && segLen >= 7) {
      const height = (bytes[off + 3]! << 8) | bytes[off + 4]!
      const width = (bytes[off + 5]! << 8) | bytes[off + 6]!
      if (width > 0 && height > 0 && width <= 20_000 && height <= 20_000) return { width, height }
      return { width: 0, height: 0 }
    }
    off += segLen
  }
  return { width: 0, height: 0 }
}

async function runFfmpegFrame(
  tools: { ffmpeg: string; prlimit: string | null },
  demuxerArgs: string[],
  inputPath: string,
  cwd: string,
  seek: string,
): Promise<Uint8Array | null> {
  const ffmpegArgs = [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-protocol_whitelist', 'file',
    '-threads', '1',
    '-analyzeduration', '2000000',
    '-probesize', '4000000',
    ...demuxerArgs,
    '-ss', seek,
    '-i', inputPath,
    '-an', '-sn', '-dn',
    '-frames:v', '1',
    '-vf', "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease",
    '-f', 'image2pipe',
    '-c:v', 'mjpeg',
    '-q:v', '4',
    '-',
  ]
  const cmd = tools.prlimit
    ? [
        tools.prlimit,
        `--as=${PRLIMIT_AS_BYTES}`,
        `--cpu=${PRLIMIT_CPU_SECS}`,
        '--fsize=0',
        `--nofile=${PRLIMIT_NOFILE}`,
        '--',
        ...ffmpegArgs,
      ]
    : ffmpegArgs

  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(cmd, {
      cwd,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      // Strip every server secret from the C decoder subprocess environment.
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        LC_ALL: 'C',
      },
    })
  } catch {
    return null
  }

  let killed = false
  const timer = setTimeout(() => {
    killed = true
    try { proc.kill('SIGKILL') } catch { /* already exited */ }
  }, TIMEOUT_MS)

  try {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value?.byteLength) continue
        total += value.byteLength
        if (total > MAX_POSTER_BYTES) {
          killed = true
          try { proc.kill('SIGKILL') } catch { /* already exited */ }
          return null
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const exitCode = await proc.exited
    if (killed || exitCode !== 0 || total === 0) return null
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged
  } catch {
    try { proc.kill('SIGKILL') } catch { /* already exited */ }
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function extractVideoPosterFromFile(
  inputPath: string,
  dir: string,
  demuxerArgs: string[],
  tools: { ffmpeg: string; prlimit: string | null },
): Promise<VideoPoster | null> {
  const run = (seek: string) => runFfmpegFrame(tools, demuxerArgs, inputPath, dir, seek)
  const raw = (await run('00:00:00.5')) ?? (await run('0'))
  if (!raw || pictureType(raw) !== 'image/jpeg') return null
  const cleaned = stripImageMetadata(raw, 'image/jpeg')
  if (pictureType(cleaned) !== 'image/jpeg' || cleaned.byteLength === 0 || cleaned.byteLength > MAX_POSTER_BYTES) return null
  const { width, height } = readJpegDimensions(cleaned)
  return { bytes: cleaned, type: 'image/jpeg', width, height }
}

/**
 * Best-effort server-side JPEG poster extraction for an uploaded video.
 * Always returns `null` (never throws) when disabled, unsupported, `ffmpeg` is missing,
 * the server is saturated, or the container fails hardened decoding.
 */
export async function extractVideoPoster(bytes: Uint8Array, mime: string): Promise<VideoPoster | null> {
  if (process.env.ROOFTOP_VIDEO_POSTER === '0') return null
  const demuxerArgs = demuxerArgsForMime(mime)
  if (!demuxerArgs || !bytes.byteLength) return null
  const tools = resolveTools()
  if (!tools.ffmpeg) return null
  const release = await acquireSlot()
  if (!release) return null

  let dir: string | null = null
  try {
    dir = mkdtempSync(join(tmpdir(), 'rooftop-vposter-'))
    const inputPath = join(dir, 'input.bin')
    writeFileSync(inputPath, bytes)
    return await extractVideoPosterFromFile(inputPath, dir, demuxerArgs, { ffmpeg: tools.ffmpeg, prlimit: tools.prlimit })
  } catch {
    return null
  } finally {
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    release()
  }
}

/**
 * Stream a bounded video upload to a temporary file and extract a hardened offline JPEG poster
 * without buffering large direct-to-R2 clips into Node/Bun heap memory.
 */
export async function extractVideoPosterFromStream(
  stream: ReadableStream<Uint8Array>,
  mime: string,
  maxBytes: number,
): Promise<VideoPoster | null> {
  if (process.env.ROOFTOP_VIDEO_POSTER === '0') {
    await stream.cancel().catch(() => undefined)
    return null
  }
  const demuxerArgs = demuxerArgsForMime(mime)
  if (!demuxerArgs || maxBytes <= 0) {
    await stream.cancel().catch(() => undefined)
    return null
  }
  const tools = resolveTools()
  if (!tools.ffmpeg) {
    await stream.cancel().catch(() => undefined)
    return null
  }
  const release = await acquireSlot()
  if (!release) {
    await stream.cancel().catch(() => undefined)
    return null
  }

  let dir: string | null = null
  try {
    dir = mkdtempSync(join(tmpdir(), 'rooftop-vposter-'))
    const inputPath = join(dir, 'input.bin')
    const out = createWriteStream(inputPath, { mode: 0o600 })
    const reader = stream.getReader()
    let written = 0
    try {
      while (written < maxBytes) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value?.byteLength) continue
        const slice = written + value.byteLength > maxBytes ? value.subarray(0, maxBytes - written) : value
        if (!out.write(slice)) {
          await new Promise<void>((resolve, reject) => {
            out.once('drain', resolve)
            out.once('error', reject)
          })
        }
        written += slice.byteLength
      }
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
      await new Promise<void>((resolve) => out.end(resolve))
    }
    if (written === 0) return null
    return await extractVideoPosterFromFile(inputPath, dir, demuxerArgs, { ffmpeg: tools.ffmpeg, prlimit: tools.prlimit })
  } catch {
    return null
  } finally {
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    release()
  }
}
