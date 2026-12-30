import { describe, expect, test } from 'bun:test'
import {
  classifyLink,
  formatCompactCount,
  formatLinkDisplay,
  isAllowedEmbedUrl,
  parseMessageLinks,
  parseYouTubeStart,
} from '../../shared/links'
import { decodeEntities, isPrivateIp, openPreviews, parseHtmlMeta } from './preview'

describe('shared/links', () => {
  test('parseMessageLinks detects https, bare www, balanced parens, <suppression>, and linksOnly', () => {
    const bare = parseMessageLinks('https://www.twitch.tv/computerbooter')
    expect(bare.linksOnly).toBe(true)
    expect(bare.links).toHaveLength(1)
    expect(bare.links[0]?.brand).toBe('twitch')
    expect(bare.links[0]?.channel).toBe('computerbooter')

    const wiki = parseMessageLinks('Check https://en.wikipedia.org/wiki/World_of_Warcraft_(film).')
    expect(wiki.linksOnly).toBe(false)
    expect(wiki.links[0]?.href).toBe('https://en.wikipedia.org/wiki/World_of_Warcraft_(film)')
    expect(wiki.links[0]?.brand).toBe('wikipedia')

    const enclosed = parseMessageLinks('See (https://rooftop.gg/rules) for details')
    expect(enclosed.links[0]?.href).toBe('https://rooftop.gg/rules')

    const www = parseMessageLinks('Go to www.github.com/oven-sh/bun now')
    expect(www.links[0]?.href).toBe('https://www.github.com/oven-sh/bun')
    expect(www.links[0]?.label).toBe('oven-sh/bun')

    const suppressed = parseMessageLinks('<https://x.com/rooftop_gg>')
    expect(suppressed.linksOnly).toBe(false)
    expect(suppressed.links).toHaveLength(0)
    expect(suppressed.segments).toEqual([
      { type: 'link', text: 'https://x.com/rooftop_gg', href: 'https://x.com/rooftop_gg', display: 'x.com/rooftop_gg', suppressed: true },
    ])

    // Skips Rooftop invite links & KLIPY GIFs so native cards are never duplicated
    const invite = parseMessageLinks('https://rooftop.gg/i/hub#r=1234')
    expect(invite.links).toHaveLength(0)
    expect(invite.linksOnly).toBe(false)

    // Deduplicates and caps at 3 preview cards
    const many = parseMessageLinks('https://a.com https://a.com https://b.com https://c.com https://d.com')
    expect(many.links.map((l) => l.domain)).toEqual(['a.com', 'b.com', 'c.com'])
    expect(many.linksOnly).toBe(false)
  })

  test('classifyLink recognizes YouTube, Twitch, X, Spotify, GitHub, Steam, and direct images', () => {
    const yt = classifyLink('https://youtu.be/dQw4w9WgXcQ?t=1m30s')
    expect(yt.brand).toBe('youtube')
    expect(yt.layout).toBe('video')
    expect(yt.videoId).toBe('dQw4w9WgXcQ')
    expect(yt.embedUrl).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0&start=90')
    expect(isAllowedEmbedUrl(yt.embedUrl)).toBe(true)

    const short = classifyLink('https://www.youtube.com/shorts/abcdefghijk')
    expect(short.badge).toBe('SHORT')
    expect(short.aspect).toBe('9:16')

    const ytChan = classifyLink('https://www.youtube.com/@askjapan9999/videos')
    expect(ytChan.brand).toBe('youtube')
    expect(ytChan.layout).toBe('profile')
    expect(ytChan.handle).toBe('@askjapan9999')

    const xProf = classifyLink('https://x.com/rooftop_gg')
    expect(xProf.brand).toBe('x')
    expect(xProf.layout).toBe('profile')
    expect(xProf.handle).toBe('@rooftop_gg')

    const xPost = classifyLink('https://x.com/jack/status/20')
    expect(xPost.brand).toBe('x')
    expect(xPost.layout).toBe('post')

    const ttVid = classifyLink('https://www.tiktok.com/@zachking/video/6768504823336815877')
    expect(ttVid.brand).toBe('tiktok')
    expect(ttVid.layout).toBe('post')
    expect(ttVid.handle).toBe('@zachking')
    expect(ttVid.badge).toBe('VIDEO')

    const ttPhoto = classifyLink('https://www.tiktok.com/@creator/photo/7312345678901234567')
    expect(ttPhoto.brand).toBe('tiktok')
    expect(ttPhoto.layout).toBe('post')
    expect(ttPhoto.badge).toBe('PHOTOS')

    const ttProf = classifyLink('https://www.tiktok.com/@zachking')
    expect(ttProf.brand).toBe('tiktok')
    expect(ttProf.layout).toBe('profile')
    expect(ttProf.handle).toBe('@zachking')

    const ttShort = classifyLink('https://vm.tiktok.com/ZM8123456/')
    expect(ttShort.brand).toBe('tiktok')
    expect(ttShort.layout).toBe('post')

    const sp = classifyLink('https://open.spotify.com/intl-fr/track/4cOdK2wGLETKBW3PvgPWqT?si=abc')
    expect(sp.brand).toBe('spotify')
    expect(sp.layout).toBe('audio')
    expect(sp.embedUrl).toBe('https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT')
    expect(isAllowedEmbedUrl(sp.embedUrl)).toBe(true)

    const img = classifyLink('https://cdn.example.com/screens/shot.webp')
    expect(img.layout).toBe('image')
    expect(img.thumb).toBe('https://cdn.example.com/screens/shot.webp')
  })

  test('formatLinkDisplay strips protocol, www, and tracking params while keeping meaningful params', () => {
    expect(formatLinkDisplay('https://www.twitch.tv/computerbooter/')).toBe('twitch.tv/computerbooter')
    expect(formatLinkDisplay('https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking123&utm_source=x')).toBe('youtube.com/watch?v=dQw4w9WgXcQ')
    expect(formatLinkDisplay('https://fr.wikipedia.org/wiki/Caf%C3%A9')).toBe('fr.wikipedia.org/wiki/Café')
    expect(parseYouTubeStart('1h2m3s')).toBe(3723)
    expect(formatCompactCount(12400)).toBe('12.4K')
    expect(formatCompactCount(12460)).toBe('12.5K')
    expect(formatCompactCount(1_500_000)).toBe('1.5M')
    expect(isAllowedEmbedUrl('https://evil.example/embed/123')).toBe(false)
    expect(isAllowedEmbedUrl('javascript:alert(1)')).toBe(false)
  })
})

describe('server/preview', () => {
  test('isPrivateIp blocks loopback, RFC1918, CGNAT, cloud metadata, and IPv4-mapped IPv6', () => {
    for (const bad of [
      '127.0.0.1', '10.0.0.1', '172.16.5.1', '192.168.1.20', '169.254.169.254',
      '100.64.0.1', '0.0.0.0', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1',
      '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1',
    ]) {
      expect(isPrivateIp(bad)).toBe(true)
    }
    for (const good of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isPrivateIp(good)).toBe(false)
    }
  })

  test('parseHtmlMeta handles both attribute orders, HTML entities, and relative asset URLs', () => {
    const html = `<!doctype html><html><head>
      <title>Fallback &amp; Title</title>
      <meta content="profile" property="og:type"/>
      <meta property="og:title" content="Tom&#39;s &quot;Stream&quot;"/>
      <meta name="description" content="Sci &amp; Tech &#x2022; Live"/>
      <meta property="og:image" content="/img/card.png"/>
      <meta property="og:image:width" content="1200"/>
      <meta property="og:image:height" content="630"/>
      <link rel="icon" href="/favicon.png"/>
      <meta name="theme-color" content="#6554FA"/>
    </head><body></body></html>`
    const meta = parseHtmlMeta(html, 'https://example.com/posts/hello')
    expect(meta.title).toBe('Tom\'s "Stream"')
    expect(meta.description).toBe('Sci & Tech • Live')
    expect(meta.type).toBe('profile')
    expect(meta.image).toBe('https://example.com/img/card.png')
    expect(meta.favicon).toBe('https://example.com/favicon.png')
    expect(meta.themeColor).toBe('#6554FA')
    expect(decodeEntities('A &amp; B &mdash; C')).toBe('A & B - C')
  })

  test('blocks SSRF targets on /api/preview', async () => {
    const previews = openPreviews()
    for (const target of [
      'http://127.0.0.1:4301/api/info',
      'http://localhost:4301/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]:8080/',
    ]) {
      const res = await previews.handle(new URL(`https://new.rooftop.gg/api/preview?url=${encodeURIComponent(target)}`), '203.0.113.10')
      expect(res.status).toBe(200)
      const data = await res.json() as { preview: unknown }
      expect(data.preview).toBeNull()
    }
    const badScheme = await previews.handle(new URL('https://new.rooftop.gg/api/preview?url=javascript:alert(1)'), '203.0.113.10')
    expect(badScheme.status).toBe(400)
  })

  test('resolves generic OG, direct images, redirects, caching, and concurrent dedupe against a live HTTP server', async () => {
    let hits = 0
    const mock = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const u = new URL(req.url)
        if (u.pathname === '/article') {
          hits++
          return new Response(
            '<html><head><meta property="og:title" content="Rooftop Launch"><meta property="og:description" content="Voice and 1080p60 screen share."><meta name="twitter:card" content="summary_large_image"><meta property="og:image" content="/og.jpg"></head><body>hello</body></html>',
            { headers: { 'content-type': 'text/html; charset=utf-8' } },
          )
        }
        if (u.pathname === '/redir') {
          return new Response(null, { status: 302, headers: { location: '/article' } })
        }
        if (u.pathname === '/pic') {
          return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } })
        }
        return new Response('nope', { status: 404 })
      },
    })
    try {
      const previews = openPreviews({ allowPrivate: true })
      const articleUrl = `http://127.0.0.1:${mock.port}/article`
      // Concurrent requests deduplicate into a single upstream fetch
      const [r1, r2] = await Promise.all([
        previews.handle(new URL(`http://localhost/api/preview?url=${encodeURIComponent(articleUrl)}`), '1.2.3.4'),
        previews.handle(new URL(`http://localhost/api/preview?url=${encodeURIComponent(articleUrl)}`), '1.2.3.5'),
      ])
      expect(r1.status).toBe(200)
      expect(r2.status).toBe(200)
      expect(hits).toBe(1)
      const d1 = await r1.json() as { preview: { title: string; layout: string; image: string } }
      expect(d1.preview.title).toBe('Rooftop Launch')
      expect(d1.preview.layout).toBe('hero')
      expect(d1.preview.image).toBe(`http://127.0.0.1:${mock.port}/og.jpg`)

      // Redirect resolves cleanly
      const redir = await previews.handle(new URL(`http://localhost/api/preview?url=${encodeURIComponent(`http://127.0.0.1:${mock.port}/redir`)}`), '1.2.3.4')
      const dr = await redir.json() as { preview: { title: string; finalUrl: string } }
      expect(dr.preview.title).toBe('Rooftop Launch')
      expect(dr.preview.finalUrl).toBe(articleUrl)

      // Direct image content-type returns image layout without downloading body
      const pic = await previews.handle(new URL(`http://localhost/api/preview?url=${encodeURIComponent(`http://127.0.0.1:${mock.port}/pic`)}`), '1.2.3.4')
      const dp = await pic.json() as { preview: { layout: string; image: string } }
      expect(dp.preview.layout).toBe('image')
      expect(dp.preview.image).toBe(`http://127.0.0.1:${mock.port}/pic`)
    } finally {
      mock.stop(true)
    }
  })

  test('resolves Twitch live & offline, YouTube video & late-OG channel, X profile & tweet, Spotify, and GitHub', async () => {
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('previews-ttv/live_user_computerbooter')) {
        return new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } })
      }
      if (url.includes('previews-ttv/live_user_offlineguy')) {
        return new Response(null, { status: 302, headers: { location: 'https://static-cdn.jtvnw.net/404.jpg' } })
      }
      if (url === 'https://www.twitch.tv/computerbooter') {
        return new Response('<head><meta property="og:title" content="ComputerBooter - Live on Twitch"><meta property="og:description" content="Retro hardware"><meta property="og:image" content="https://cdn.twitch.tv/cb.jpg"></head>', { headers: { 'content-type': 'text/html' } })
      }
      if (url === 'https://www.twitch.tv/offlineguy') {
        return new Response('<head><meta property="og:title" content="OfflineGuy - Twitch"><meta property="og:description" content="FPS nightly"><meta property="og:image" content="https://cdn.twitch.tv/off.jpg"></head>', { headers: { 'content-type': 'text/html' } })
      }
      if (url.startsWith('https://www.youtube.com/oembed')) {
        return Response.json({ title: 'Demo Video', author_name: 'Demo Author', thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' })
      }
      if (url === 'https://www.youtube.com/@askjapan9999/videos') {
        const pad = ' '.repeat(600_000)
        return new Response(`<html><head><title>Askjapan - YouTube</title>${pad}</head><body><meta property="og:title" content="Askjapan"><meta property="og:image" content="https://yt3.googleusercontent.com/avatar.jpg"></body></html>`, { headers: { 'content-type': 'text/html' } })
      }
      if (url === 'https://api.fxtwitter.com/rooftop_gg') {
        return Response.json({ user: { name: 'Rooftop', screen_name: 'rooftop_gg', description: 'Voice & 1080p60.', avatar_url: 'https://pbs.twimg.com/a_normal.png', banner_url: 'https://pbs.twimg.com/banner.jpg' } })
      }
      if (url === 'https://api.fxtwitter.com/demo/status/42') {
        return Response.json({ tweet: {
          author: { name: 'Demo' },
          quote: { author: { screen_name: 'friend' }, text: 'Quoted text', quote: { text: 'nested' } },
          media: {
            photos: ['http://pbs.twimg.com/unsafe', 'https://example.org/a', ...[1, 1, 2, 3, 4, 5].map(i => 'https://pbs.twimg.com/' + i)].map(url => ({ url })),
            videos: [{ url: 'https://video.twimg.com.evil.example/a.mp4' }, { url: 'https://video.twimg.com/demo.mp4?tag=1' }],
          },
        } })
      }
      if (url === 'https://api.fxtwitter.com/jack/status/20') {
        return Response.json({ tweet: { text: 'just setting up my twttr', likes: 325000, retweets: 126000, author: { name: 'jack', screen_name: 'jack', avatar_url: 'https://pbs.twimg.com/j_normal.jpg' } } })
      }
      if (url.startsWith('https://open.spotify.com/oembed')) {
        return Response.json({ title: 'Never Gonna Give You Up', thumbnail_url: 'https://i.scdn.co/image/cover' })
      }
      if (url === 'https://github.com/oven-sh/bun') {
        return new Response('<head><meta property="og:site_name" content="GitHub"><meta property="og:title" content="GitHub - oven-sh/bun: Fast JS runtime"><meta property="og:description" content="Fast JS runtime - oven-sh/bun"><meta name="twitter:card" content="summary_large_image"><meta property="og:image" content="https://opengraph.githubassets.com/bun"></head>', { headers: { 'content-type': 'text/html' } })
      }
      return new Response(String(init?.method ?? 'GET'), { status: 404 })
    }) as typeof fetch

    const previews = openPreviews({ allowPrivate: true, fetcher: fakeFetch })

    const twLive = (await previews.resolve('https://www.twitch.tv/computerbooter')).preview!
    expect(twLive.live).toBe(true)
    expect(twLive.layout).toBe('video')
    expect(twLive.title).toBe('ComputerBooter')
    expect(twLive.avatar).toBe('https://cdn.twitch.tv/cb.jpg')
    expect(twLive.image).toContain('live_user_computerbooter-640x360.jpg')

    const twOff = (await previews.resolve('https://www.twitch.tv/offlineguy')).preview!
    expect(twOff.live).toBe(false)
    expect(twOff.layout).toBe('profile')
    expect(twOff.title).toBe('OfflineGuy')

    const ytVid = (await previews.resolve('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).preview!
    expect(ytVid.layout).toBe('video')
    expect(ytVid.title).toBe('Demo Video')
    expect(ytVid.author).toBe('Demo Author')
    expect(ytVid.embedUrl).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0')

    const ytCh = (await previews.resolve('https://www.youtube.com/@askjapan9999/videos')).preview!
    expect(ytCh.layout).toBe('profile')
    expect(ytCh.title).toBe('Askjapan')
    expect(ytCh.badge).toBe('VIDEOS')
    expect(ytCh.avatar).toBe('https://yt3.googleusercontent.com/avatar.jpg')

    const xProf = (await previews.resolve('https://x.com/rooftop_gg')).preview!
    expect(xProf.layout).toBe('profile')
    expect(xProf.title).toBe('Rooftop')
    expect(xProf.avatar).toBe('https://pbs.twimg.com/a_400x400.png')
    expect(xProf.banner).toBe('https://pbs.twimg.com/banner.jpg')

    const xTweet = (await previews.resolve('https://x.com/jack/status/20')).preview!
    const rich = (await previews.resolve('https://x.com/demo/status/42')).preview!
    expect(rich.photos).toEqual([1, 2, 3, 4].map(i => 'https://pbs.twimg.com/' + i))
    expect(rich.image).toBe(rich.photos![0])
    expect(rich.video).toBe('https://video.twimg.com/demo.mp4?tag=1')
    expect(rich.quote).toEqual({ author: '@friend', text: 'Quoted text' })
    expect(xTweet.layout).toBe('post')
    expect(xTweet.description).toBe('just setting up my twttr')
    expect(xTweet.stats).toEqual(['♥ 325K', '↻ 126K'])

    const sp = (await previews.resolve('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).preview!
    expect(sp.layout).toBe('audio')
    expect(sp.embedUrl).toBe('https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT')

    const gh = (await previews.resolve('https://github.com/oven-sh/bun')).preview!
    expect(gh.layout).toBe('hero')
    expect(gh.title).toBe('oven-sh/bun')
    expect(gh.description).toBe('Fast JS runtime')

    // X HTML OG fallback strips redundant "(@handle) on X" suffix
    const fallbackX = openPreviews({
      allowPrivate: true,
      fetcher: (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('api.fxtwitter.com')) return new Response('down', { status: 503 })
        return new Response('<head><meta property="og:type" content="profile"><meta property="og:title" content="Rooftop (@rooftop_gg) on X"><meta name="twitter:description" content="Voice with friends."><meta name="twitter:image" content="https://pbs.twimg.com/b.jpg"></head>', { headers: { 'content-type': 'text/html' } })
      }) as typeof fetch,
    })
    const xHtml = (await fallbackX.resolve('https://x.com/rooftop_gg')).preview!
    expect(xHtml.layout).toBe('profile')
    expect(xHtml.title).toBe('Rooftop')
    expect(xHtml.handle).toBe('@rooftop_gg')

    // YouTube oEmbed 403 (embed-disabled) falls back to watch page OG metadata
    const ytFallback = openPreviews({
      allowPrivate: true,
      fetcher: (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.startsWith('https://www.youtube.com/oembed')) return new Response('Forbidden', { status: 403 })
        if (url === 'https://www.youtube.com/watch?v=abc123DEF45') {
          return new Response('<head><meta property="og:title" content="Embed Disabled Clip - YouTube"><meta property="og:image" content="https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg"></head>', { headers: { 'content-type': 'text/html' } })
        }
        return new Response('nope', { status: 404 })
      }) as typeof fetch,
    })
    const ytNoEmbed = (await ytFallback.resolve('https://www.youtube.com/watch?v=abc123DEF45')).preview!
    expect(ytNoEmbed.layout).toBe('video')
    expect(ytNoEmbed.title).toBe('Embed Disabled Clip')
    expect(ytNoEmbed.image).toBe('https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg')

    // YouTube total upstream failure still produces deterministic i.ytimg.com thumbnail + embed
    const ytOffline = openPreviews({
      allowPrivate: true,
      fetcher: (async () => new Response('down', { status: 503 })) as unknown as typeof fetch,
    })
    const ytDet = (await ytOffline.resolve('https://youtu.be/dQw4w9WgXcQ')).preview!
    expect(ytDet.layout).toBe('video')
    expect(ytDet.brand).toBe('youtube')
    expect(ytDet.image).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')
    expect(ytDet.embedUrl).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0')

    // X tweet falls back to publish.twitter.com/oembed when FxTwitter fails
    const xOembedFallback = openPreviews({
      allowPrivate: true,
      fetcher: (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('api.fxtwitter.com')) return new Response('down', { status: 503 })
        if (url.includes('publish.twitter.com/oembed')) {
          return Response.json({
            author_name: 'Rooftop App',
            author_url: 'https://twitter.com/rooftop_gg',
            html: '<blockquote class="twitter-tweet"><p lang="en">Hello &amp; welcome to Rooftop!<br>Voice chat built right.</p></blockquote>',
          })
        }
        return new Response('<head><title>X</title></head>', { headers: { 'content-type': 'text/html' } })
      }) as unknown as typeof fetch,
    })
    const xOem = (await xOembedFallback.resolve('https://x.com/rooftop_gg/status/1234567890')).preview!
    expect(xOem.layout).toBe('post')
    expect(xOem.brand).toBe('x')
    expect(xOem.author).toBe('Rooftop App')
    expect(xOem.handle).toBe('@rooftop_gg')
    expect(xOem.description).toBe('Hello & welcome to Rooftop! Voice chat built right.')

    // X JS-wall shell (<title>X</title>) never returns an empty "X" generic card
    const xShell = openPreviews({
      allowPrivate: true,
      fetcher: (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('api.fxtwitter.com') || url.includes('publish.twitter.com')) return new Response('down', { status: 503 })
        return new Response('<head><title>X</title></head>', { headers: { 'content-type': 'text/html' } })
      }) as unknown as typeof fetch,
    })
    const xPostFallback = (await xShell.resolve('https://x.com/rash_dev/status/999')).preview!
    expect(xPostFallback.layout).toBe('post')
    expect(xPostFallback.brand).toBe('x')
    expect(xPostFallback.handle).toBe('@rash_dev')
    expect(xPostFallback.title).toBeUndefined()

    // TikTok video (including vm.tiktok.com redirect) extracts author, caption, cover, avatar, and stats from rehydration JSON
    const ttRehydHtml = `<html><head><title>TikTok - Make Your Day</title><meta property="og:title" content="TikTok · Visit TikTok to discover videos!"><meta property="og:image" content="https://lf16-tiktok-web.tiktokcdn-us.com/generic.png"></head><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.video-detail': {
          itemInfo: {
            itemStruct: {
              desc: 'They rejected my application to Hogwarts #magic',
              author: {
                nickname: 'Zach King',
                uniqueId: 'zachking',
                avatarMedium: 'https://p16-sign.tiktokcdn.com/avatar.jpeg',
              },
              video: {
                cover: 'https://p16-sign.tiktokcdn.com/cover.jpeg',
                originCover: 'https://p16-sign.tiktokcdn.com/origin-cover.jpeg',
              },
              stats: { diggCount: 25400000, commentCount: 412000 },
            },
          },
        },
      },
    })}</script></body></html>`
    const ttProfileHtml = `<html><head><title>Zach King (@zachking) | TikTok</title></head><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': {
          userInfo: {
            user: {
              nickname: 'Zach King',
              uniqueId: 'zachking',
              signature: 'Filmmaker & magician',
              avatarMedium: 'https://p16-sign.tiktokcdn.com/avatar.jpeg',
            },
          },
        },
      },
    })}</script></body></html>`
    const ttFetcher = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === 'https://vm.tiktok.com/ZM8magic/') {
        return new Response(null, { status: 302, headers: { location: 'https://www.tiktok.com/@zachking/video/6768504823336815877' } })
      }
      if (url === 'https://www.tiktok.com/@zachking/video/6768504823336815877') {
        return new Response(ttRehydHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      }
      if (url === 'https://www.tiktok.com/@zachking') {
        return new Response(ttProfileHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      }
      if (url === 'https://www.tiktok.com/@oembedonly/video/999') {
        return new Response('<html><head><title>TikTok - Make Your Day</title></head><body></body></html>', { headers: { 'content-type': 'text/html' } })
      }
      if (url.startsWith('https://www.tiktok.com/oembed') && url.includes('oembedonly')) {
        return Response.json({
          title: 'Fallback clip from oEmbed',
          author_name: 'Oembed Creator',
          author_unique_id: 'oembedonly',
          thumbnail_url: 'https://p16-sign.tiktokcdn.com/oembed-thumb.jpg',
        })
      }
      if (url === 'https://www.tiktok.com/@walled/video/111') {
        return new Response('<html><head><title>TikTok - Make Your Day</title><meta property="og:title" content="Visit TikTok to discover videos!"></head><body></body></html>', { headers: { 'content-type': 'text/html' } })
      }
      return new Response('nope', { status: 404 })
    }) as typeof fetch

    const ttPreviews = openPreviews({ allowPrivate: true, fetcher: ttFetcher })
    const ttShortResolved = (await ttPreviews.resolve('https://vm.tiktok.com/ZM8magic/')).preview!
    expect(ttShortResolved.brand).toBe('tiktok')
    expect(ttShortResolved.layout).toBe('post')
    expect(ttShortResolved.author).toBe('Zach King')
    expect(ttShortResolved.handle).toBe('@zachking')
    expect(ttShortResolved.description).toBe('They rejected my application to Hogwarts #magic')
    expect(ttShortResolved.image).toBe('https://p16-sign.tiktokcdn.com/cover.jpeg')
    expect(ttShortResolved.avatar).toBe('https://p16-sign.tiktokcdn.com/avatar.jpeg')
    expect(ttShortResolved.stats).toEqual(['♥ 25.4M', '💬 412K'])

    const ttProfileResolved = (await ttPreviews.resolve('https://www.tiktok.com/@zachking')).preview!
    expect(ttProfileResolved.brand).toBe('tiktok')
    expect(ttProfileResolved.layout).toBe('profile')
    expect(ttProfileResolved.title).toBe('Zach King')
    expect(ttProfileResolved.handle).toBe('@zachking')
    expect(ttProfileResolved.description).toBe('Filmmaker & magician')
    expect(ttProfileResolved.avatar).toBe('https://p16-sign.tiktokcdn.com/avatar.jpeg')

    const ttOembedResolved = (await ttPreviews.resolve('https://www.tiktok.com/@oembedonly/video/999')).preview!
    expect(ttOembedResolved.brand).toBe('tiktok')
    expect(ttOembedResolved.layout).toBe('post')
    expect(ttOembedResolved.author).toBe('Oembed Creator')
    expect(ttOembedResolved.handle).toBe('@oembedonly')
    expect(ttOembedResolved.description).toBe('Fallback clip from oEmbed')
    expect(ttOembedResolved.image).toBe('https://p16-sign.tiktokcdn.com/oembed-thumb.jpg')

    const ttWalled = (await ttPreviews.resolve('https://www.tiktok.com/@walled/video/111')).preview!
    expect(ttWalled.brand).toBe('tiktok')
    expect(ttWalled.handle).toBe('@walled')
    expect(ttWalled.title).toBeUndefined()
  })

  test('isPrivateIp blocks IPv6 SIIT, expanded IPv4-mapped, NAT64, and non-global ranges while allowing global IPv6', () => {
    expect(isPrivateIp('::ffff:0:127.0.0.1')).toBe(true)
    expect(isPrivateIp('0000:0000:0000:0000:ffff:0000:7f00:0001')).toBe(true)
    expect(isPrivateIp('0000:0000:0000:0000:0000:ffff:a9fe:a9fe')).toBe(true)
    expect(isPrivateIp('0064:ff9b:0000:0000:0000:0000:7f00:0001')).toBe(true)
    expect(isPrivateIp('2001:db8::1')).toBe(true)
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false)
  })
})
