import { describe, expect, test } from 'bun:test'
import {
  WATCH_PRESETS,
  cleanWatchTitle,
  detectWatchScrub,
  isValidTwitchParent,
  parseTwitchTarget,
  parseWatchTarget,
  parseYouTubeVideoId,
  twitchChatEmbedUrl,
  twitchEmbedUrl,
  watchExternalUrl,
  watchMountStartSec,
  watchPositionMs,
  watchThumbnailUrl,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from './watch'

describe('Watch Together shared helpers', () => {
  test('parseYouTubeVideoId extracts strict 11-char IDs from all YouTube URL forms and rejects invalid inputs', () => {
    expect(parseYouTubeVideoId('jfKfPfyJRdk')).toBe('jfKfPfyJRdk')
    expect(parseYouTubeVideoId('https://www.youtube.com/watch?v=jfKfPfyJRdk&t=42s')).toBe('jfKfPfyJRdk')
    expect(parseYouTubeVideoId('https://youtu.be/4xDzrJKXOOY?si=abc123')).toBe('4xDzrJKXOOY')
    expect(parseYouTubeVideoId('https://www.youtube.com/live/5yx6BWlEVcY?feature=share')).toBe('5yx6BWlEVcY')
    expect(parseYouTubeVideoId('https://youtube.com/shorts/Dx5qFachd3A')).toBe('Dx5qFachd3A')
    expect(parseYouTubeVideoId('https://music.youtube.com/watch?v=S_MOd40zlYU')).toBe('S_MOd40zlYU')
    expect(parseYouTubeVideoId('https://www.youtube-nocookie.com/embed/mIYzp5rcTvU')).toBe('mIYzp5rcTvU')
    expect(parseYouTubeVideoId('youtu.be/jfKfPfyJRdk')).toBe('jfKfPfyJRdk')

    expect(parseYouTubeVideoId('')).toBeNull()
    expect(parseYouTubeVideoId('javascript:alert(1)')).toBeNull()
    expect(parseYouTubeVideoId('https://evil.example/watch?v=jfKfPfyJRdk')).toBeNull()
    expect(parseYouTubeVideoId('https://youtube.com/watch?v=short')).toBeNull()
    expect(parseYouTubeVideoId('jfKfPfyJRd!')).toBeNull()
    expect(parseYouTubeVideoId(null)).toBeNull()
  })

  test('all curated WATCH_PRESETS carry valid YouTube IDs and clean titles', () => {
    expect(WATCH_PRESETS.length).toBeGreaterThanOrEqual(5)
    for (const p of WATCH_PRESETS) {
      expect(parseYouTubeVideoId(p.videoId)).toBe(p.videoId)
      expect(cleanWatchTitle('', p.videoId)).toBe(p.title)
      expect(youtubeThumbnailUrl(p.videoId)).toContain(p.videoId)
    }
  })

  test('watchPositionMs advances only while playing and pins livestreams to 0', () => {
    expect(watchPositionMs({ playing: true, atMs: 10_000, updatedAt: 1000 }, 6000)).toBe(15_000)
    expect(watchPositionMs({ playing: false, atMs: 10_000, updatedAt: 1000 }, 6000)).toBe(10_000)
    expect(watchPositionMs({ playing: true, atMs: 10_000, updatedAt: 8000 }, 6000)).toBe(10_000)
    expect(watchPositionMs({ playing: true, atMs: 10_000, updatedAt: 1000, live: true }, 99_000)).toBe(0)
  })

  test('youtubeEmbedUrl always targets youtube-nocookie with enablejsapi=1', () => {
    const url = youtubeEmbedUrl('jfKfPfyJRdk', 'https://rooftop.gg', { autoplay: true, startSec: 32.8 })
    expect(url).toStartWith('https://www.youtube-nocookie.com/embed/jfKfPfyJRdk?')
    expect(url).toContain('enablejsapi=1')
    expect(url).toContain('autoplay=1')
    expect(url).toContain('start=32')
    expect(url).toContain('origin=https%3A%2F%2Frooftop.gg')
  })

  test('parseWatchTarget & Twitch embed helpers enforce strict ToS-compliant URLs and parent domains', () => {
    expect(parseTwitchTarget('https://www.twitch.tv/kamet0')).toEqual({
      provider: 'twitch',
      kind: 'live',
      videoId: 'kamet0',
      live: true,
      defaultTitle: 'kamet0 · Twitch',
    })
    expect(parseTwitchTarget('twitch.tv/OTPLoL_')).toEqual({
      provider: 'twitch',
      kind: 'live',
      videoId: 'otplol_',
      live: true,
      defaultTitle: 'OTPLoL_ · Twitch',
    })
    expect(parseTwitchTarget('twitch:gotaga')).toEqual({
      provider: 'twitch',
      kind: 'live',
      videoId: 'gotaga',
      live: true,
      defaultTitle: 'gotaga · Twitch',
    })
    expect(parseTwitchTarget('https://www.twitch.tv/videos/2184930211')).toEqual({
      provider: 'twitch',
      kind: 'vod',
      videoId: '2184930211',
      live: false,
      defaultTitle: 'Twitch VOD #2184930211',
    })
    expect(parseTwitchTarget('https://clips.twitch.tv/FancySlug-abc123')).toEqual({
      provider: 'twitch',
      kind: 'clip',
      videoId: 'FancySlug-abc123',
      live: false,
      defaultTitle: 'Clip Twitch',
    })
    expect(parseTwitchTarget('https://www.twitch.tv/directory')).toBeNull()
    expect(parseWatchTarget('https://twitch.tv/kamet0')?.provider).toBe('twitch')
    expect(parseWatchTarget('https://youtu.be/jfKfPfyJRdk')?.provider).toBe('youtube')
    expect(parseWatchTarget('https://www.youtube.com/live/jfKfPfyJRdk')).toEqual({
      provider: 'youtube',
      videoId: 'jfKfPfyJRdk',
      live: false,
    })
    expect(parseWatchTarget('kamet0', 'twitch', 'live')?.videoId).toBe('kamet0')
    expect(parseWatchTarget('directory', 'twitch', 'live')).toBeNull()

    expect(isValidTwitchParent('rooftop.gg')).toBe(true)
    expect(isValidTwitchParent('127.0.0.1')).toBe(true)
    expect(isValidTwitchParent('localhost')).toBe(true)
    expect(isValidTwitchParent('')).toBe(false)
    expect(isValidTwitchParent('-')).toBe(false)

    const twLive = twitchEmbedUrl('kamet0', 'live', 'rooftop.gg', { autoplay: true })
    expect(twLive).toBe('https://player.twitch.tv/?channel=kamet0&parent=rooftop.gg&autoplay=true&muted=false')
    expect(twitchEmbedUrl('kamet0', 'live', '')).toBeNull()
    expect(twitchEmbedUrl('2184930211', 'vod', '127.0.0.1', { startSec: 95 })).toContain('video=2184930211&parent=127.0.0.1')
    expect(twitchEmbedUrl('FancySlug-abc123', 'clip', 'rooftop.gg')).toStartWith('https://clips.twitch.tv/embed?')
    expect(twitchChatEmbedUrl('kamet0', 'rooftop.gg')).toBe('https://www.twitch.tv/embed/kamet0/chat?parent=rooftop.gg&darkpopout')
    expect(watchThumbnailUrl({ provider: 'twitch', kind: 'live', videoId: 'kamet0' })).toContain('live_user_kamet0')
    expect(watchExternalUrl({ provider: 'twitch', kind: 'live', videoId: 'kamet0' })).toBe('https://www.twitch.tv/kamet0')
    expect(youtubeEmbedUrl('dQw4w9WgXcQ', 'https://rooftop.gg', { host: 'youtube' })).toStartWith('https://www.youtube.com/embed/dQw4w9WgXcQ?')
  })

  test('watchMountStartSec keeps fresh starts at 0:00 and preserves late-join offsets', () => {
    expect(watchMountStartSec(0, false)).toBe(0)
    expect(watchMountStartSec(1.8, false)).toBe(0)
    expect(watchMountStartSec(1.99, false)).toBe(0)
    expect(watchMountStartSec(2.0, false)).toBe(2)
    expect(watchMountStartSec(42.7, false)).toBe(42)
    expect(watchMountStartSec(42.7, true)).toBe(0)
    expect(youtubeEmbedUrl('2g5Hz17C4is', 'https://rooftop.gg', { startSec: watchMountStartSec(1.8) })).not.toContain('start=')
  })

  test('detectWatchScrub catches rewinds to 0:00 and forward jumps while ignoring normal playback or buffering stalls', () => {
    // Rewinding from 5s back to 0s must trigger a scrub event
    expect(detectWatchScrub({ prevSec: 5.0, nextSec: 0.0, elapsedMs: 500, playing: true })).toBe(true)
    // Short rewind from 1.5s back to 0s
    expect(detectWatchScrub({ prevSec: 1.5, nextSec: 0.0, elapsedMs: 400, playing: true })).toBe(true)
    // Normal continuous playback tick
    expect(detectWatchScrub({ prevSec: 5.0, nextSec: 5.5, elapsedMs: 500, playing: true })).toBe(false)
    // Buffering stall (elapsed 3s, video stayed at 5.0s) must NOT trigger a fake seek
    expect(detectWatchScrub({ prevSec: 5.0, nextSec: 5.0, elapsedMs: 3000, playing: true })).toBe(false)
    // Forward scrub while playing or paused
    expect(detectWatchScrub({ prevSec: 5.0, nextSec: 25.0, elapsedMs: 500, playing: true })).toBe(true)
    expect(detectWatchScrub({ prevSec: 5.0, nextSec: 8.0, elapsedMs: 500, playing: false })).toBe(true)
  })
})
