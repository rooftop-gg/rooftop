// Someone deletes their own account on the hosted service: an answer is kept without a name, no answer asks once by email,
// and neither ever stands in the way of the deletion. Resend is played here, nothing goes out.
import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StoredFeedback } from '../host/feedback'
import { start } from '../host/start'
import { folder } from '../tests/testkit'
import { goodbyeAnswer, goodbyeFrom, renderGoodbyeEmail } from './goodbye-mail'
import type { MailLocale } from './otp-mail'
import { openAccountService } from './service'

const LOCALES: MailLocale[] = ['fr', 'en', 'es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar']
const FROM = 'Heri <heri@guild.test>'
const ENV = {
  RESEND_API_KEY: 'key', MAIL_FROM: 'Codes <codes@guild.test>', ROOFTOP_GOODBYE_FROM: FROM, ZENHOOK_ACTIVITY_URL: 'http://hook.test/activity', ZENHOOK_FEEDBACK_URL: 'http://hook.test/feedback',
  REVIEW_EMAIL: 'review@example.com', REVIEW_CODE: '246810', FEEDBACK_MAIL_TO: undefined, ZENHOOK_URL: undefined, MAIL_REPLY_TO: undefined, ROOFTOP_URL: undefined, ROOFTOP_METRICS_EXCLUDE_ACCOUNTS: undefined,
}
const PROXY = 'proxy-secret-goodbye'
interface Mail { from: string; reply_to?: string; to: string[]; subject: string; text: string; html: string }

const realFetch = globalThis.fetch
let envBefore: Record<string, string | undefined> = {}
let mails: Mail[] = []
let alerts: { url: string; body: string }[] = []
/** What Resend does with the goodbye email; the codes always leave. */
let resend: () => Promise<Response> = async () => Response.json({ id: '1' })
let srv: ReturnType<typeof start> | undefined
let data = ''
let ip = 0

beforeEach(() => {
  envBefore = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]))
  for (const [name, value] of Object.entries(ENV)) set(name, value)
  mails = []
  alerts = []
  resend = async () => Response.json({ id: '1' })
  globalThis.fetch = (async (to: string | URL | Request, init?: RequestInit) => {
    const url = to instanceof Request ? to.url : String(to)
    if (url === 'https://api.resend.com/emails') {
      const mail = JSON.parse(String(init?.body)) as Mail
      mails.push(mail)
      return mail.from === ENV.MAIL_FROM ? Response.json({ id: '1' }) : resend()
    }
    if (url.startsWith('http://hook.test/')) { alerts.push({ url, body: String(init?.body) }); return new Response(null, { status: 201 }) }
    if (!url.startsWith('http://127.0.0.1:')) throw new Error(`no network here: ${url}`)
    return realFetch(to, init)
  }) as typeof fetch
})
afterEach(async () => {
  await srv?.stop()
  srv = undefined
  globalThis.fetch = realFetch
  for (const [name, value] of Object.entries(envBefore)) set(name, value)
})
function set(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

function open(places = 'guild.test', at = folder()): void {
  data = at
  srv = start({ port: 0, data, media: false, quiet: true, places, ...(places ? { main: 'hub' } : {}), appOrigin: 'https://guild.test', accountService: { proxySecret: PROXY, checkMx: async () => true } })
}
async function ask(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`http://127.0.0.1:${srv!.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host: 'new.guild.test', origin: 'https://guild.test', 'content-type': 'application/json', 'x-rooftop-proxy-secret': PROXY, 'x-rooftop-client-ip': `203.0.113.${ip}`, 'x-rooftop-public-origin': 'https://guild.test', ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
  return { status: res.status, body: await res.json() as Record<string, any> }
}
/** Someone signed in, each from their own address; without a name, their account is still pending. */
async function person(email: string, name = '', lang = ''): Promise<{ cookie: string }> {
  ip += 1
  if (email !== ENV.REVIEW_EMAIL) expect((await ask('/account/auth/email-otp/send-verification-otp', { email })).status).toBe(200)
  const otp = email === ENV.REVIEW_EMAIL ? ENV.REVIEW_CODE : mails.findLast((mail) => mail.to[0] === email)!.subject.match(/\b(\d{6})\b/)![1]
  const signed = await ask('/account/auth/sign-in/email-otp', { email, otp })
  expect(signed.status).toBe(200)
  const headers = { cookie: `rooftop.session_token=${signed.body.token}` }
  if (name) expect((await ask('/account', { name, ...(lang ? { lang } : {}) }, headers)).status).toBe(200)
  return headers
}
const goodbyes = (): Mail[] => mails.filter((mail) => mail.from !== ENV.MAIL_FROM)
const kept = (): StoredFeedback[] => {
  const dir = join(data, 'feedback')
  return existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as StoredFeedback) : []
}

test('an answer is kept among the feedbacks with nothing of who wrote it, and no email goes', async () => {
  open()
  const lea = await person('lea@example.com', 'LeaRose')
  const id = (await ask('/account', undefined, lea)).body.player as string
  const gone = await ask('/account/delete', { reasons: ['bugs', 'friends', 'bugs', 'nonsense', 4], why: '  Too quiet.  ' }, lea)
  expect([gone.status, gone.body.deleted]).toEqual([200, true])
  expect(goodbyes()).toEqual([])
  const [item, ...more] = kept()
  expect(more).toEqual([])
  expect(item).toMatchObject({
    at: item!.at,
    name: 'Goodbye',
    text: "My friends aren't here, Bugs\n\nToo quiet.",
    view: 'goodbye',
    version: '',
    size: '',
    platform: 'web',
    shot: '',
  })
  expect(item!.diagnostics).toContain('account_age_days=0')
  expect(item!.diagnostics).toContain('spaces=0')
  expect(item!.diagnostics).toContain('friends=0')
  expect(item!.diagnostics).toContain('had_voice=false')
  const [alert] = alerts.filter((one) => one.url.endsWith('/feedback'))
  expect(alert!.body).toContain('Too quiet.')
  for (const said of [alert!.body, JSON.stringify(item)]) for (const who of ['LeaRose', 'lea@example.com', id]) expect(said).not.toContain(who)
})

test('goodbye attaches anonymous platform, version, and scrubbed client diagnostics while stripping all PII', async () => {
  open()
  const lea = await person('secret.lea@example.com', 'LeaSecret')
  const id = (await ask('/account', undefined, lea)).body.player as string
  const gone = await ask(
    '/account/delete',
    {
      reasons: ['bugs'],
      why: 'Audio cut out',
      version: '3974',
      platform: 'desktop · Windows',
      diag: `voice: mic_open_failed for LeaSecret (secret.lea@example.com) id=${id} ip=192.168.1.42 path=C:\\Users\\LeaSecret\\AppData token=supersecret123`,
    },
    { ...lea, 'x-rooftop-device': JSON.stringify({ kind: 'desktop', os: 'Windows', version: '3974' }) },
  )
  expect([gone.status, gone.body.deleted]).toEqual([200, true])
  const [item] = kept()
  expect(item).toBeDefined()
  expect(item!.version).toBe('3974')
  expect(item!.platform).toBe('desktop · Windows')
  expect(item!.diagnostics).toContain('mic_open_failed')
  expect(item!.diagnostics).toContain('account_age_days=0')
  const serialized = JSON.stringify(item)
  for (const leaked of ['LeaSecret', 'secret.lea@example.com', id, '192.168.1.42', 'supersecret123']) {
    expect(serialized).not.toContain(leaked)
  }
})

test('the alert of a deletion does not say whose account it was', async () => {
  open()
  const lea = await person('lea@example.com', 'LeaRose')
  await ask('/account/delete', { reasons: ['trying'] }, lea)
  const deleted = alerts.map((one) => one.body).filter((body) => body.includes('Account deleted'))
  expect(deleted).toHaveLength(1)
  expect(deleted[0]).not.toContain('LeaRose')
  expect(deleted[0]).not.toContain('actor')
})

test('without an answer, one email goes, from and back to the same person, in each of the eleven languages', async () => {
  open()
  for (const [i, lang] of LOCALES.entries()) {
    const email = `someone${i}@example.com`
    const who = await person(email, `Someone${i}`, lang)
    expect((await ask('/account', undefined, who)).body.goodbye).toEqual({ mail: true })
    // The language of the account, whatever this browser says. An older app sends an empty body.
    expect((await ask('/account/delete', {}, { ...who, 'x-lang': lang === 'de' ? 'fr' : 'de' })).status).toBe(200)
    expect(goodbyes()).toHaveLength(i + 1)
    expect(goodbyes()[i]).toEqual({ from: FROM, reply_to: FROM, to: [email], ...renderGoodbyeEmail(lang) })
  }
  expect(new Set(goodbyes().map((mail) => mail.text)).size).toBe(LOCALES.length)
  expect(kept()).toEqual([])
}, 30_000)

test('an account without a language is written to in the one of its browser, else in English', async () => {
  open()
  for (const [i, [header, lang]] of ([['pt-PT', 'pt-PT'], ['es-MX', 'es-419'], ['', 'en']] as const).entries()) {
    const who = await person(`plain${i}@example.com`, `Plain${i}`)
    const db = new Database(join(data, 'accounts.db'))
    db.query('UPDATE account_users SET lang = NULL').run()
    db.close()
    await ask('/account/delete', {}, { ...who, ...(header ? { 'x-lang': header } : {}) })
    expect(goodbyes().at(-1)!.subject).toBe(renderGoodbyeEmail(lang).subject)
  }
})

test('the email is a few plain paragraphs, right to left in Arabic', () => {
  const { subject, text, html } = renderGoodbyeEmail('en')
  expect(subject).toBe('Your Rooftop account is deleted')
  expect(text.split('\n\n')).toHaveLength(5)
  expect(text.endsWith('\n\nHeri')).toBe(true)
  for (const lang of LOCALES) expect(renderGoodbyeEmail(lang).html).not.toMatch(/<(?!\/?(?:div|p)\b)|https?:/)
  expect(html).not.toContain('rtl')
  expect(renderGoodbyeEmail('ar').html).toContain('dir="rtl"')
})

test('nobody is written to when they have no name yet, are the review account, or are ours', async () => {
  open()
  const internal = await person('monitor@example.com', 'Monitor')
  // One of our own accounts: the server is told so as it starts.
  process.env.ROOFTOP_METRICS_EXCLUDE_ACCOUNTS = (await ask('/account', undefined, internal)).body.player as string
  await srv!.stop()
  open('guild.test', data)
  for (const who of [internal, await person('pending@example.com'), await person(ENV.REVIEW_EMAIL, 'Reviewer')]) {
    expect((await ask('/account', undefined, who)).body.goodbye).toEqual({ mail: false })
    expect((await ask('/account/delete', {}, who)).status).toBe(200)
  }
  expect(goodbyes()).toEqual([])
})

test('an agent is not asked and cannot delete; an account the team deletes gets no email', async () => {
  open()
  const lea = await person('lea@example.com', 'LeaRose')
  const agent = await ask('/account/agents', { label: 'Helper', scopes: ['read'] }, lea)
  const asAgent = { authorization: `Bearer ${agent.body.token}` }
  const seen = await ask('/account', undefined, asAgent)
  expect([seen.body.agent, seen.body.goodbye]).toEqual([true, undefined])
  expect((await ask('/account/delete', {}, asAgent)).status).toBe(403)
  const service = openAccountService({ dataDir: data, autoGenerateKey: true, domain: 'guild.test' })
  expect(service!.deleteUser((await ask('/account', undefined, lea)).body.player as string)).toBe(true)
  service!.close()
  expect((await ask('/account', undefined, lea)).body.signedIn).toBe(false)
  expect(goodbyes()).toEqual([])
  expect(kept()).toEqual([])
})

test('a private server asks nothing, keeps no answer and writes to nobody', async () => {
  open('')
  for (const [i, body] of [{}, { reasons: ['bugs'], why: 'no' }].entries()) {
    const who = await person(`home${i}@example.com`, `Home${i}`)
    expect((await ask('/account', undefined, who)).body).not.toHaveProperty('goodbye')
    expect((await ask('/account/delete', body, who)).status).toBe(200)
  }
  expect(goodbyes()).toEqual([])
  expect(kept()).toEqual([])
})

test('without its address or its key, or with an address that is none, nothing is announced nor sent', async () => {
  expect(goodbyeFrom()).toBe(FROM)
  process.env.ROOFTOP_GOODBYE_FROM = 'heri@guild.test'
  expect(goodbyeFrom()).toBe('heri@guild.test')
  for (const bad of ['', 'Heri', 'Heri <heri>', 'Heri <heri@guild.test', 'a@guild.test, b@guild.test', 'Heri\nBcc: x <heri@guild.test>']) {
    process.env.ROOFTOP_GOODBYE_FROM = bad
    expect(goodbyeFrom()).toBe('')
  }
  open()
  const lea = await person('lea@example.com', 'LeaRose')
  expect((await ask('/account', undefined, lea)).body.goodbye).toEqual({ mail: false })
  process.env.ROOFTOP_GOODBYE_FROM = FROM
  delete process.env.RESEND_API_KEY
  expect((await ask('/account', undefined, lea)).body.goodbye).toEqual({ mail: false })
  expect((await ask('/account/delete', {}, lea)).status).toBe(200)
  expect(goodbyes()).toEqual([])
})

test('an email that fails, or never answers, changes nothing: the account is gone, asked once, its address in no log', async () => {
  open()
  const said: string[] = []
  const before = { log: console.log, warn: console.warn, error: console.error }
  for (const how of ['log', 'warn', 'error'] as const) console[how] = (...words: unknown[]) => { said.push(words.join(' ')) }
  try {
    const ways = [async () => Response.json({ name: 'nope' }, { status: 500 }), async () => { throw new Error('cut') }, () => new Promise<Response>(() => {})]
    for (const [i, way] of ways.entries()) {
      resend = way
      const email = `fails${i}@example.com`
      const who = await person(email, `Fails${i}`)
      const gone = await ask('/account/delete', {}, who)
      expect([gone.status, gone.body.deleted]).toEqual([200, true])
      expect((await ask('/account', undefined, who)).body.signedIn).toBe(false)
      expect(goodbyes()).toHaveLength(i + 1)
      expect(said.join('\n')).not.toContain(email)
    }
  } finally { Object.assign(console, before) }
})

test('a body that makes no sense is no answer, and never an error', async () => {
  for (const body of [{}, { reasons: 'bugs', why: 7 }, { reasons: [null, {}, ['bugs'], 'toString'], why: '   ' }, { reasons: { 0: 'bugs' } }]) expect(goodbyeAnswer(body as Record<string, unknown>)).toBe('')
  expect(goodbyeAnswer({ why: 'x'.repeat(900) })).toHaveLength(500)
  open()
  const lea = await person('lea@example.com', 'LeaRose')
  expect((await ask('/account/delete', '{"reasons": [', lea)).status).toBe(200)
  expect(goodbyes()).toHaveLength(1)
  expect(kept()).toEqual([])
})
