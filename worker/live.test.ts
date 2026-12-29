import { RADIO_PRESETS } from '../shared/radio'
import worker from './app'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(import.meta.dir, '..', file), 'utf8')

test('Rooftop Live leads the radio list with a separate YouTube link on web and desktop', () => {
  const url = 'https://srv1308206.hstgr.cloud/rooftop.mp3'
  expect(RADIO_PRESETS[0]).toMatchObject({ id: 'rooftop', url })
  expect(read('clients/web/watch-ui/radio-form.ts')).toContain('assets/rooftop-mark.svg')
  expect(read('clients/desktop/src/ui/watch/radio.rs')).toContain('rooftop-r-glyph')
  expect(read('clients/desktop/crates/rooftop-audio/src/radio/stations.rs')).toContain(url)
  for (const file of ['clients/web/watch-ui/radio-form.ts', 'clients/desktop/src/ui/watch/radio.rs']) {
    expect(read(file)).toContain('https://rooftop.gg/app/live')
    expect(read(file)).toContain('Watch on YouTube')
  }
  for (const file of ['clients/web/watch-ui/launcher.ts', 'clients/desktop/src/ui/watch/launcher.rs']) {
    expect(read(file)).not.toContain('https://rooftop.gg/app/live')
  }
})

test('the station link and old bookmarks go to the same YouTube live without forwarding query data', async () => {
  const env = { ASSETS: { fetch: async () => new Response('app') } }
  for (const path of ['/app/live', '/app/live/', '/app/live.html']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await worker.fetch(new Request('https://rooftop.gg' + path + '?next=elsewhere', { method }), env)
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('https://www.youtube.com/watch?v=l9wmMFV1L30')
    }
  }
  expect((await worker.fetch(new Request('https://rooftop.gg/app/lives'), env)).status).toBe(200)
})

test('Watch Together no longer offers the old YouTube radio shortcuts on web or desktop', () => {
  for (const file of ['clients/web/watch-ui/url-form.ts', 'clients/desktop/src/ui/watch/mod.rs']) {
    expect(read(file)).not.toContain('WATCH_PRESETS')
  }
  for (const panel of ['launcher', 'drawer', 'radio-stage']) {
    expect(read('clients/web/watch-ui/' + panel + '.ts')).not.toContain('buildPresetsGrid')
    expect(read('clients/desktop/src/ui/watch/' + panel.replace('radio-stage', 'radio') + '.rs')).not.toContain('render_presets_row')
  }
})
