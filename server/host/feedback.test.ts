import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { feedbackLink, forgetFeedback, serveFeedback, handleFeedbackPost, toOffice } from './feedback'
import { handleFeedbackStt, parseFeedbackVerb, resolveWhisperStt } from '../services/feedback-stt'

const dirs: string[] = []
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-fb-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

// 1x1 transparent PNG
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

describe('feedback', () => {
  test('a feedback goes with all its files, when its account is deleted and when it is too old', async () => {
    const data = makeDir()
    const dir = join(data, 'feedback')
    mkdirSync(dir)
    const old = new Date(Date.now() - 181 * 86_400_000)
    const file = (name: string, text = 'x', at?: Date): void => {
      writeFileSync(join(dir, name), text)
      if (at) utimesSync(join(dir, name), at, at)
    }
    const kinds = ['.jpg', '.png', '.mp4', '.webm', '.mov', '-1.jpg', '-1.png', '-5.jpg', '-5.png']
    for (const [stem, account, at] of [['gone', 'ada', undefined], ['kept', 'mat', undefined], ['aged', 'zoe', old]] as const) {
      file(`${stem}.json`, JSON.stringify({ account }), at)
      for (const kind of kinds) file(`${stem}${kind}`)
    }
    file('gone-6.jpg') // Past the six pictures of a feedback: not one of its files.
    file('broken.json', '{')
    const left = (stem: string): number => readdirSync(dir).filter((one) => one.startsWith(stem)).length

    forgetFeedback(data, '')
    forgetFeedback(join(data, 'nowhere'), 'ada')
    expect(left('gone')).toBe(11)
    forgetFeedback(data, 'ada')
    expect([left('gone'), left('kept'), left('aged'), left('broken')]).toEqual([1, 10, 10, 1])

    // The next one sent sweeps the old one away.
    const res = await handleFeedbackPost(new Request('https://new.rooftop.gg/api/feedback', { method: 'POST', body: JSON.stringify({ text: 'hello' }) }), {
      dataDir: data, who: 'acc-sweep', name: 'Ada', publicBase: '',
    })
    expect(res.status).toBe(201)
    expect([left('kept'), left('aged'), left('broken')]).toEqual([10, 0, 1])
  })

  test('stores feedback with screenshot and serves secret token HTML + JSON + image', async () => {
    const dir = makeDir()
    let notifiedUrl = ''
    const req = new Request('https://new.rooftop.gg/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Le bouton plein écran manque', shot: TINY_PNG, view: 'community', version: '351', platform: 'web', diagnostics: '[00:01] mic=USB rate=48000 <ok>' }),
    })
    const res = await handleFeedbackPost(req, {
      dataDir: dir,
      who: 'acc-1',
      name: 'Alexandre',
      publicBase: 'https://new.rooftop.gg',
      onSaved: ({ url }) => { notifiedUrl = url },
    })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { ok: boolean; id: string; url: string }
    expect(body.ok).toBe(true)
    expect(body.id).toMatch(/^[0-9a-f]{32}$/)
    expect(notifiedUrl).toBe(`https://new.rooftop.gg/feedback/${body.id}`)

    const htmlRes = serveFeedback(`${body.id}`, dir)
    expect(htmlRes?.status).toBe(200)
    expect(htmlRes?.headers.get('x-robots-tag')).toBe('noindex')
    const html = await htmlRes!.text()
    expect(html).toContain('Le bouton plein écran manque')
    expect(html).toContain(`${body.id}.png`)
    expect(html).toContain('Diagnostics / Logs')
    expect(html).toContain('[00:01] mic=USB rate=48000 &lt;ok&gt;')

    const jsonRes = serveFeedback(`${body.id}`, dir, true)
    expect(jsonRes?.status).toBe(200)
    const saved = (await jsonRes!.json()) as { text: string; shot: string; name: string }
    expect(saved.name).toBe('Alexandre')
    expect(saved.shot).toBe(`${body.id}.png`)

    const imgRes = serveFeedback(`${body.id}.png`, dir)
    expect(imgRes?.status).toBe(200)
    expect(imgRes?.headers.get('content-type')).toBe('image/png')
  })

  test('sends Resend email notification with verified sender, reply_to, and keeps account email off public token viewer', async () => {
    const dir = makeDir()
    const origFetch = globalThis.fetch
    const prevKey = process.env.RESEND_API_KEY
    const prevTo = process.env.FEEDBACK_MAIL_TO
    const prevFrom = process.env.ROOFTOP_MAIL_FROM
    const prevMailFrom = process.env.MAIL_FROM
    let mailed: { from?: string; to?: string[]; reply_to?: string; subject?: string; text?: string } | null = null
    process.env.RESEND_API_KEY = 're_test_key'
    delete process.env.FEEDBACK_MAIL_TO
    delete process.env.ROOFTOP_MAIL_FROM
    delete process.env.MAIL_FROM
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      mailed = JSON.parse(String(init?.body ?? '{}')) as { from?: string; to?: string[]; reply_to?: string; subject?: string; text?: string }
      return new Response(JSON.stringify({ id: 'em_1' }), { status: 200 })
    }) as unknown as typeof fetch
    try {
      // Without FEEDBACK_MAIL_TO and ROOFTOP_MAIL_FROM configured, self-hosted instances never mail a hardcoded address.
      const unconfiguredReq = new Request('https://new.rooftop.gg/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'No recipient configured', view: 'dm', version: '383', platform: 'linux' }),
      })
      const unconfiguredRes = await handleFeedbackPost(unconfiguredReq, {
        dataDir: dir,
        who: 'acc-no-mail',
        name: 'SelfHoster',
        publicBase: 'https://new.rooftop.gg',
      })
      expect(unconfiguredRes.status).toBe(201)
      await new Promise((r) => setTimeout(r, 20))
      expect(mailed).toBeNull()

      // Even with FEEDBACK_MAIL_TO set, never fall back to a hardcoded vendor sender when ROOFTOP_MAIL_FROM/MAIL_FROM is unset.
      process.env.FEEDBACK_MAIL_TO = 'ops@example.com'
      const noFromReq = new Request('https://new.rooftop.gg/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'No sender configured', view: 'dm', version: '383', platform: 'linux' }),
      })
      expect((await handleFeedbackPost(noFromReq, { dataDir: dir, who: 'acc-no-from', name: 'SelfHoster', publicBase: 'https://new.rooftop.gg' })).status).toBe(201)
      await new Promise((r) => setTimeout(r, 20))
      expect(mailed).toBeNull()

      // With FEEDBACK_MAIL_TO and ROOFTOP_MAIL_FROM configured, sends Resend notification with Reply-To and keeps email off public viewer.
      process.env.ROOFTOP_MAIL_FROM = 'Rooftop <noreply@example.com>'
      const req = new Request('https://new.rooftop.gg/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Test notif mail', view: 'dm', version: '383', platform: 'linux' }),
      })
      const res = await handleFeedbackPost(req, {
        dataDir: dir,
        who: 'acc-mail',
        name: 'Heri',
        email: 'heri@example.com',
        publicBase: 'https://new.rooftop.gg',
      })
      expect(res.status).toBe(201)
      const body = (await res.json()) as { id: string }
      await new Promise((r) => setTimeout(r, 20))
      expect(mailed).not.toBeNull()
      expect(mailed!.from).toBe('Rooftop <noreply@example.com>')
      expect(mailed!.to).toEqual(['ops@example.com'])
      expect(mailed!.reply_to).toBe('heri@example.com')
      expect(mailed!.subject).toContain('Heri')
      expect(mailed!.text).toContain('Email : heri@example.com')
      expect(mailed!.text).toContain('Test notif mail')
      expect(mailed!.text).toContain('https://new.rooftop.gg/feedback/')

      // Account email must stay private and never appear on the feedback's page
      const html = await serveFeedback(`${body.id}`, dir).text()
      const jsonText = await serveFeedback(`${body.id}`, dir, true).text()
      expect(html).not.toContain('heri@example.com')
      expect(jsonText).not.toContain('heri@example.com')
    } finally {
      globalThis.fetch = origFetch
      if (prevKey !== undefined) process.env.RESEND_API_KEY = prevKey
      else delete process.env.RESEND_API_KEY
      if (prevTo !== undefined) process.env.FEEDBACK_MAIL_TO = prevTo
      else delete process.env.FEEDBACK_MAIL_TO
      if (prevFrom !== undefined) process.env.ROOFTOP_MAIL_FROM = prevFrom
      else delete process.env.ROOFTOP_MAIL_FROM
      if (prevMailFrom !== undefined) process.env.MAIL_FROM = prevMailFrom
      else delete process.env.MAIL_FROM
    }
  })

  test('rejects empty feedback without text or valid image', async () => {
    const dir = makeDir()
    const req = new Request('https://new.rooftop.gg/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ', shot: 'data:image/png;base64,not-a-png' }),
    })
    const res = await handleFeedbackPost(req, { dataDir: dir, who: 'acc-2', name: 'Test', publicBase: 'https://new.rooftop.gg' })
    expect(res.status).toBe(400)
  })

  test('stores multiple screenshots (auto + manual, capped at 6) and serves every image', async () => {
    const dir = makeDir()
    const req = new Request('https://new.rooftop.gg/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Auto + deux captures manuelles',
        shots: [TINY_PNG, TINY_PNG, TINY_PNG, TINY_PNG, TINY_PNG, TINY_PNG, TINY_PNG],
        view: 'native-gpui',
        version: '883',
        platform: 'linux-x86_64',
      }),
    })
    const res = await handleFeedbackPost(req, {
      dataDir: dir,
      who: 'acc-multi',
      name: 'Alexandre',
      publicBase: 'https://new.rooftop.gg',
    })
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }

    const jsonRes = serveFeedback(`${id}`, dir, true)
    expect(jsonRes?.status).toBe(200)
    const saved = (await jsonRes!.json()) as { shot: string; shots: string[] }
    expect(saved.shot).toBe(`${id}.png`)
    expect(saved.shots).toEqual([
      `${id}.png`,
      `${id}-1.png`,
      `${id}-2.png`,
      `${id}-3.png`,
      `${id}-4.png`,
      `${id}-5.png`,
    ])

    const img0 = serveFeedback(`${id}.png`, dir)
    const img2 = serveFeedback(`${id}-2.png`, dir)
    const img6 = serveFeedback(`${id}-6.png`, dir)
    expect(img0?.status).toBe(200)
    expect(img2?.status).toBe(200)
    expect(img6?.status).toBe(404)

    const htmlRes = serveFeedback(`${id}`, dir)
    const html = await htmlRes!.text()
    expect(html).toContain(`${id}.png`)
    expect(html).toContain(`${id}-1.png`)
    expect(html).toContain(`${id}-5.png`)
    expect(html).toContain('Capture 1 (contexte)')
    expect(html).toContain('Capture 6')
  })

  test('stores a short feedback video (MP4/WebM magic bytes), renders <video>, serves it, and rejects spoofed video bytes', async () => {
    const dir = makeDir()
    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00])
    const mp4Url = `data:video/mp4;base64,${fakeMp4.toString('base64')}`
    const badReq = new Request('https://new.rooftop.gg/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '', video: `data:video/mp4;base64,${Buffer.from('not-a-video').toString('base64')}` }),
    })
    const badRes = await handleFeedbackPost(badReq, { dataDir: dir, who: 'acc-vid-bad', name: 'Test', publicBase: 'https://new.rooftop.gg' })
    expect(badRes.status).toBe(400)

    const req = new Request('https://new.rooftop.gg/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Bug reproduit en vidéo', video: mp4Url, view: 'room', version: '2843', platform: 'web' }),
    })
    const res = await handleFeedbackPost(req, { dataDir: dir, who: 'acc-vid', name: 'Castella', publicBase: 'https://new.rooftop.gg' })
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }

    const htmlRes = serveFeedback(`${id}`, dir)
    expect(htmlRes?.status).toBe(200)
    expect(htmlRes?.headers.get('content-security-policy')).toContain("media-src 'self'")
    const html = await htmlRes!.text()
    expect(html).toContain(`<video controls playsinline preload="metadata" src="/api/admin/feedbacks/file/${id}.mp4"`)

    const vidRes = serveFeedback(`${id}.mp4`, dir)
    expect(vidRes?.status).toBe(200)
    expect(vidRes?.headers.get('content-type')).toBe('video/mp4')
    expect(Buffer.from(await vidRes!.arrayBuffer())).toEqual(fakeMp4)
  })
})

describe('resolveWhisperStt', () => {
  test('picks custom, Groq, or OpenAI endpoints cleanly and returns null when unconfigured', () => {
    expect(resolveWhisperStt({ OPENAI_API_KEY: 'k' })?.url).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(resolveWhisperStt({ GROQ_API_KEY: 'k', OPENAI_API_KEY: 'o' })?.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
    expect(resolveWhisperStt({ ROOFTOP_TRANSCRIBE_URL: 'https://stt.example.com/x', GROQ_API_KEY: 'k' })).toMatchObject({ url: 'https://stt.example.com/x', key: '', provider: 'custom' })
    expect(resolveWhisperStt({})).toBeNull()
  })
})

describe('voice feedback STT & the back office', () => {
  test('parses FR and EN voice commands cleanly', () => {
    expect(parseFeedbackVerb('Envoie !')).toBe('send')
    expect(parseFeedbackVerb("C'est bon")).toBe('send')
    expect(parseFeedbackVerb('Send it.')).toBe('send')
    expect(parseFeedbackVerb('Annule')).toBe('cancel')
    expect(parseFeedbackVerb('Never mind')).toBe('cancel')
    expect(parseFeedbackVerb("Le son grésille quand quelqu'un partage")).toBe('words')
  })

  test('proxies audio chunk to ROOFTOP_STT_URL and returns parsed verb', async () => {
    const prevUrl = process.env.ROOFTOP_STT_URL
    const prevKey = process.env.ROOFTOP_STT_KEY
    const prevFetch = globalThis.fetch
    process.env.ROOFTOP_STT_URL = 'http://stt.local/stt'
    process.env.ROOFTOP_STT_KEY = 'stt-secret'
    let seenAuth = ''
    let seenUrl = ''
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input)
      const h = new Headers(init?.headers)
      seenAuth = h.get('authorization') ?? ''
      return Response.json({ text: 'Le micro coupe dans le salon', lang: 'fr', engine: 'parakeet-ultra' })
    }) as typeof fetch
    try {
      const req = new Request('https://new.rooftop.gg/api/feedback/stt?lang=fr&kind=wav&final=1', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]),
      })
      const res = await handleFeedbackStt(req, 'voice-user-1')
      expect(res.status).toBe(200)
      const data = (await res.json()) as { ok: boolean; text: string; verb: string; engine: string }
      expect(data).toMatchObject({ ok: true, text: 'Le micro coupe dans le salon', verb: 'words', engine: 'parakeet-ultra' })
      expect(seenAuth).toBe('Bearer stt-secret')
      expect(seenUrl).toContain('lang=fr')
    } finally {
      globalThis.fetch = prevFetch
      if (prevUrl !== undefined) process.env.ROOFTOP_STT_URL = prevUrl
      else delete process.env.ROOFTOP_STT_URL
      if (prevKey !== undefined) process.env.ROOFTOP_STT_KEY = prevKey
      else delete process.env.ROOFTOP_STT_KEY
    }
  })

  test('skips voice command parsing when commands=0 so transition phrases stay verbatim', async () => {
    const prevUrl = process.env.ROOFTOP_STT_URL
    const prevFetch = globalThis.fetch
    process.env.ROOFTOP_STT_URL = 'http://stt.local/stt'
    let phrase = "C'est bon"
    globalThis.fetch = (async () =>
      Response.json({ text: phrase, lang: 'fr', engine: 'parakeet-ultra' })) as unknown as typeof fetch
    try {
      for (const sample of ["C'est bon", 'vas-y', 'rien']) {
        phrase = sample
        const req = new Request('https://new.rooftop.gg/api/feedback/stt?lang=fr&kind=wav&final=1&commands=0', {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav' },
          body: new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]),
        })
        const res = await handleFeedbackStt(req, 'voice-user-nocommands')
        expect(res.status).toBe(200)
        const data = (await res.json()) as { ok: boolean; text: string; rawText: string; verb: string }
        expect(data).toMatchObject({ ok: true, verb: 'words', text: sample, rawText: sample })
      }
    } finally {
      globalThis.fetch = prevFetch
      if (prevUrl !== undefined) process.env.ROOFTOP_STT_URL = prevUrl
      else delete process.env.ROOFTOP_STT_URL
    }
  })

  test('a saved spoken feedback is handed over as the back office keeps it, and leaves for nowhere else', async () => {
    const prevFetch = globalThis.fetch
    let outbound = 0
    globalThis.fetch = (async () => { outbound += 1; return Response.json({}) }) as unknown as typeof fetch
    const dataDir = mkdtempSync(join(tmpdir(), 'rooftop-fb-office-'))
    const kept: ReturnType<typeof toOffice>[] = []
    try {
      const res = await handleFeedbackPost(new Request('https://new.rooftop.gg/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Dicté en direct', spoken: true, source: 'native', view: 'room', version: '569.0.0', platform: 'linux' }),
      }), { dataDir, who: 'acc-sync', name: 'Alex', publicBase: 'https://new.rooftop.gg', onSaved: (saved) => { kept.push(toOffice(saved)) } })
      const { id, url } = await res.json() as { id: string; url: string }
      expect(kept).toEqual([expect.objectContaining({ id: `rooftop:${id}`, viewerUrl: url, source: 'native', author: 'acc-sync', authorName: 'Alex', text: 'Dicté en direct', spoken: true })])
      expect(outbound).toBe(0)
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
      globalThis.fetch = prevFetch
    }
  })
})

test('the address in an alert shows nothing by itself: it leads to the back office', async () => {
  const token = 'a'.repeat(32)
  for (const name of [token, `${token}.png`, `${token}-2.jpg`, `${token}.mp4`]) {
    const res = feedbackLink(new URL(`https://new.rooftop.gg/feedback/${name}?json`), 'https://rooftop.gg/')!
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`https://rooftop.gg/api/admin/feedbacks/file/${name}`)
    expect(await res.text()).toBe('')
  }
  for (const name of ['x', '/evil.example', `${token}.json`, `${token}/../x`]) expect(feedbackLink(new URL(`https://new.rooftop.gg/feedback/${name}`))!.status).toBe(404)
  expect(feedbackLink(new URL('https://new.rooftop.gg/other'))).toBeNull()
})
