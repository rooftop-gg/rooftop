import { expect, test } from 'bun:test'
import {
  RADIO_PRESETS, cleanCustomRadioName, cleanRadioGenre, cleanRadioTitle, findRadioPreset,
  parseRadioStreamUrl, visibleCustomRadios,
} from './radio'

test('every curated radio preset has a unique id and passes strict HTTPS URL validation', () => {
  const ids = new Set<string>()
  for (const preset of RADIO_PRESETS) {
    expect(ids.has(preset.id)).toBe(false)
    ids.add(preset.id)
    expect(parseRadioStreamUrl(preset.url)).toBe(preset.url)
    expect(findRadioPreset(preset.id)?.url).toBe(preset.url)
    expect(findRadioPreset(preset.url)?.id).toBe(preset.id)
  }
})

test('parseRadioStreamUrl accepts public HTTPS radio streams and rejects unsafe/local/YouTube URLs', () => {
  expect(parseRadioStreamUrl('https://stream.nightride.fm/chillsynth.mp3')).toBe('https://stream.nightride.fm/chillsynth.mp3')
  expect(parseRadioStreamUrl('  https://icecast.radiofrance.fr/fip-midfi.mp3  ')).toBe('https://icecast.radiofrance.fr/fip-midfi.mp3')
  expect(parseRadioStreamUrl('https://example.org:8443/live/stream.aac?token=abc')).toBe('https://example.org:8443/live/stream.aac?token=abc')

  // Reject cleartext HTTP, non-HTTPS schemes, credentials, whitespace
  expect(parseRadioStreamUrl('http://stream.nightride.fm/chillsynth.mp3')).toBeNull()
  expect(parseRadioStreamUrl('javascript:alert(1)')).toBeNull()
  expect(parseRadioStreamUrl('file:///etc/passwd')).toBeNull()
  expect(parseRadioStreamUrl('https://user:pass@stream.nightride.fm/chillsynth.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://stream.nightride.fm/chill synth.mp3')).toBeNull()

  // Reject loopback, private LAN, link-local, metadata, IPv6 literals, bare hostnames
  expect(parseRadioStreamUrl('https://localhost/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://radio.local/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://127.0.0.1/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://10.0.0.5/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://192.168.1.20/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://172.16.0.1/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://169.254.169.254/latest/meta-data')).toBeNull()
  expect(parseRadioStreamUrl('https://[::1]/stream.mp3')).toBeNull()
  expect(parseRadioStreamUrl('https://intranet/stream.mp3')).toBeNull()

  // Reject YouTube URLs (handled by Watch Together tab)
  expect(parseRadioStreamUrl('https://www.youtube.com/watch?v=rFZHOHl-L8A')).toBeNull()
  expect(parseRadioStreamUrl('https://youtu.be/rFZHOHl-L8A')).toBeNull()
})

test('cleanRadioTitle and cleanRadioGenre derive friendly defaults for presets and custom URLs', () => {
  expect(cleanRadioTitle(undefined, 'https://icecast.radiofrance.fr/fipjazz-midfi.mp3')).toBe('FIP Jazz · Café')
  expect(cleanRadioTitle('  Mon Flux Custom  ', 'https://radio.example.com/chill.mp3')).toBe('Mon Flux Custom')
  expect(cleanRadioTitle(undefined, 'https://radio.example.com/deep-chill.mp3')).toBe('radio.example.com · deep chill')
  expect(cleanRadioGenre(undefined, 'fip-jazz')).toBe('Jazz Café')
})

test('cleanCustomRadioName and visibleCustomRadios enforce cross-server sharing rules', () => {
  expect(cleanCustomRadioName('  Chill Beats  ', 'https://youtube.com/playlist?list=PL123')).toBe('Chill Beats')
  expect(cleanCustomRadioName('', 'https://radio.example.com/night.mp3')).toBe('radio.example.com · night')
  expect(cleanCustomRadioName('x'.repeat(80), 'https://radio.example.com/a.mp3').length).toBeLessThanOrEqual(48)

  const list = [
    { id: '1', name: 'Global', url: 'https://a.example/1', allServers: true, createdAt: 1 },
    { id: '2', name: 'Srv A', url: 'https://a.example/2', allServers: false, serverKey: 'srv-a', createdAt: 2 },
    { id: '3', name: 'Srv B', url: 'https://a.example/3', allServers: false, serverKey: 'srv-b', createdAt: 3 },
  ]
  expect(visibleCustomRadios(list, 'srv-a').map((x) => x.id)).toEqual(['1', '2'])
  expect(visibleCustomRadios(list, 'srv-b').map((x) => x.id)).toEqual(['1', '3'])
  expect(visibleCustomRadios(list, 'srv-c').map((x) => x.id)).toEqual(['1'])
})
