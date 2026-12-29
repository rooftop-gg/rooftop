import { expect, test } from 'bun:test'
import { openGifs } from './gifs'

/** KLIPY as the app's server meets it: what it was asked, and one GIF per answer. */
function klipy(status = 200) {
  const asked: URL[] = []
  const file = (size: number) => ({ webp: { url: `https://static.klipy.com/ii/a/${size}.webp`, width: size, height: size / 2, size: 1 }, gif: { url: `https://static.klipy.com/ii/a/${size}.gif`, width: size, height: size / 2, size: 2 } })
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      asked.push(new URL(request.url))
      if (status !== 200) return new Response('no', { status })
      return Response.json({ result: true, data: { data: [{ id: 1, slug: 'snore', title: 'Snoring', type: 'gif', file: { hd: file(640), md: file(400), sm: file(200), xs: file(100) } }, { id: 2, type: 'ad' }], has_next: true } })
    },
  })
  return { asked, api: `http://localhost:${server.port}`, stop: () => server.stop(true) }
}
const ask = (query: string): URL => new URL(`https://new.rooftop.gg/api/gifs?${query}`)

test('a word asks KLIPY once in a while, and the app gets what it shows', async () => {
  const fake = klipy()
  const gifs = openGifs({ key: 'the-key', api: fake.api })
  const got = await gifs.find(ask('q=Snore%20%20&lang=fr&who=install-1'), '1.2.3.4')
  expect(got.status).toBe(200)
  expect(got.headers.get('access-control-allow-origin')).toBe('*')
  expect(await got.json()).toEqual({ gifs: [{ url: 'https://static.klipy.com/ii/a/400.webp', preview: 'https://static.klipy.com/ii/a/200.webp', width: 400, height: 200, title: 'Snoring' }], more: true })
  const sent = fake.asked[0]!
  expect(sent.pathname).toBe('/api/v1/the-key/gifs/search')
  expect(Object.fromEntries(sent.searchParams)).toMatchObject({ q: 'snore', locale: 'fr', customer_id: 'install-1', content_filter: 'medium' })
  // The same word again, by someone else: kept, not asked.
  await gifs.find(ask('q=snore&lang=fr&who=install-2'), '5.6.7.8')
  expect(fake.asked.length).toBe(1)
  // Nothing typed: what is popular.
  await gifs.find(ask('lang=en'), '1.2.3.4')
  expect(fake.asked[1]!.pathname).toBe('/api/v1/the-key/gifs/trending')
  expect(fake.asked[1]!.searchParams.get('locale')).toBe('us')
  fake.stop()
})

test('one address asks at most sixty times a minute, and KLIPY failing gives an empty board and one word', async () => {
  const fake = klipy(429)
  const said: string[] = []
  const gifs = openGifs({ key: 'the-key', api: fake.api, failed: (why) => said.push(why) })
  const first = await gifs.find(ask('q=a'), '1.2.3.4')
  expect(first.status).toBe(502)
  expect(await first.json()).toEqual({ gifs: [], more: false })
  expect(said).toEqual(['KLIPY answered 429'])
  for (let n = 1; n < 60; n += 1) await gifs.find(ask(`q=a${n}`), '1.2.3.4')
  expect((await gifs.find(ask('q=more'), '1.2.3.4')).status).toBe(429)
  expect((await gifs.find(ask('q=more'), '9.9.9.9')).status).toBe(502)
  expect((await openGifs({ key: '', api: fake.api }).find(ask('q=a'), '1.2.3.4')).status).toBe(503)
  fake.stop()
})
