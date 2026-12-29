import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cutMp4, joinMp4, readMp4Film } from './mp4-clip'
import { parseClipFilm } from './clip-film'

function hasFfmpeg(): boolean {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false }
}

test('fragmented MP4 (H.264 + AAC) trims cleanly at keyframe moof boundaries with rebased tfdt and decodes with 0 errors', () => {
  if (!hasFfmpeg()) return
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-fmp4-test-'))
  try {
    const srcPath = join(dir, 'src.mp4')
    // Generate a 6s fragmented MP4 with 1s keyframes (matches browser MediaRecorder fMP4 output).
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ac', '1', '-ar', '48000', '-b:a', '96k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      srcPath,
    ])
    const bytes = new Uint8Array(readFileSync(srcPath))
    const film = readMp4Film(bytes)
    expect(film).not.toBeNull()
    expect(film!.length).toBeGreaterThanOrEqual(5500)
    expect(film!.fragments.filter((f) => f.hasVideo && f.isKey).length).toBeGreaterThanOrEqual(5)

    // Unified ClipFilm wrapper detects fMP4 automatically
    const unified = parseClipFilm(bytes, 'video/mp4')
    expect(unified?.ext).toBe('mp4')

    // Trim [2200ms .. 5100ms] -> snaps start to 2000ms keyframe fragment, rebases tfdt to 0!
    const trimmed = cutMp4(film!, 2200, 5100)
    expect(trimmed.length).toBeGreaterThan(2000)
    expect(trimmed.length).toBeLessThan(bytes.length)

    const trimmedPath = join(dir, 'cut.mp4')
    writeFileSync(trimmedPath, trimmed)

    // Re-read trimmed MP4: must start at 0 ms and span ~3s
    const parsedCut = readMp4Film(trimmed)
    expect(parsedCut).not.toBeNull()
    expect(parsedCut!.fragments[0]!.atMs).toBe(0)
    expect(parsedCut!.length).toBeGreaterThanOrEqual(2500)
    expect(parsedCut!.length).toBeLessThanOrEqual(4200)

    // Validate with real ffprobe + strict 0-error ffmpeg decode of both H.264 video and AAC audio!
    const probe = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height,sample_rate',
      '-of', 'compact=p=0:nk=1',
      trimmedPath,
    ], { encoding: 'utf8' })
    expect(probe).toContain('h264|video|640|360')
    expect(probe).toContain('aac|audio|48000')
    execFileSync('ffmpeg', ['-v', 'error', '-i', trimmedPath, '-f', 'null', '-'])

    // Rolling chunk join: drop first two fragments from tail and verify joinMp4 recovers a valid film!
    const dropAt = film!.fragments[2]!.start
    const joined = joinMp4(bytes.subarray(0, film!.fragments[0]!.end), bytes.subarray(dropAt))
    const joinedFilm = readMp4Film(joined)
    expect(joinedFilm).not.toBeNull()
    expect(joinedFilm!.fragments.length).toBe(film!.fragments.length - 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
