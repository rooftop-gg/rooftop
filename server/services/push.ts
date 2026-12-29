/**
 * What reaches a phone whose app is not running. Only Apple and Google can wake a phone, so they carry it, sealed: the phone
 * made the key and gave it to us, we close the box, and all they see is that someone got something.
 *
 *   ROOFTOP_APNS_KEY_ID, ROOFTOP_APNS_TEAM_ID, ROOFTOP_APNS_KEY_FILE    Apple's push key; the topic is the app's id
 *   ROOFTOP_FCM_FILE                                                  Google's service account, as a JSON file
 *
 * Without them nothing goes out, and nothing else changes.
 */
import { createCipheriv, createHash, createSign, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect, type ClientHttp2Session } from 'node:http2'

export interface PushDevice { token: string; platform: 'ios' | 'android'; key: string; lang: string; sandbox: boolean; voipToken?: string }
/**
 * What the phone reads once it has opened the box. `key` is what a press opens: dm:<id>, ask:<id>, friend:<id>, call:<id>, room:<id>:<base>, tag:<ch>:<msg>:<base>.
 * `quiet`: it updates the notification already shown for that key, without a sound.
 * `senderId`/`senderName`/`avatar`: enables iOS Communication Notifications (`INSendMessageIntent`) with circular avatar & Focus bypass.
 */
export interface PushWords {
  key: string
  title: string
  body: string
  kind?: 'dm' | 'call' | 'tag' | 'room' | 'ask' | 'friend' | 'test'
  badge?: number
  quiet?: true
  senderId?: string
  senderName?: string
  avatar?: string
}
/** Silent cross-device clear instruction: dismisses notifications already read on another device and syncs exact iOS badge. */
export interface PushClear {
  keys: string[]
  badge: number
}
/** `gone`: that phone will never answer again, the app left it. */
export type PushResult = 'sent' | 'gone' | 'failed'
export interface Push {
  send(device: PushDevice, words: PushWords): Promise<{ result: PushResult; why?: string; endpoint?: 'production' | 'sandbox' | 'fcm' }>
  clear?(device: PushDevice, payload: PushClear): Promise<{ result: PushResult; why?: string; endpoint?: 'production' | 'sandbox' | 'fcm' }>
}

interface Config {
  apns?: { keyId: string; teamId: string; key: string; topic: string; production?: string; sandbox?: string }
  fcm?: { projectId: string; clientEmail: string; privateKey: string; tokenUrl?: string; sendUrl?: string }
}

/** Nonce, then what is closed, then the tag: what CryptoKit's sealed box and Java's GCM both read. */
export function sealBox(key: string, payload: unknown): string {
  const nonce = randomBytes(12)
  const box = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), nonce)
  const closed = Buffer.concat([box.update(JSON.stringify(payload), 'utf8'), box.final()])
  return Buffer.concat([nonce, closed, box.getAuthTag()]).toString('base64')
}
export function seal(key: string, words: PushWords): string {
  return sealBox(key, words)
}
export const goodKey = (key: unknown): key is string => typeof key === 'string' && Buffer.from(key, 'base64').length === 32

/** The same id for the same conversation on the same phone, and nothing about who: a newer word replaces the older one. */
const collapse = (device: PushDevice, words: PushWords): string => createHash('sha256').update(`${device.key}|${words.key}`).digest('hex').slice(0, 32)
const collapseClear = (device: PushDevice, keys: readonly string[]): string => createHash('sha256').update(`${device.key}|clear|${keys.join(',')}`).digest('hex').slice(0, 32)
const url64 = (data: string | Buffer): string => Buffer.from(data).toString('base64url')
function signed(algorithm: 'ES256' | 'RS256', head: object, claims: object, key: string): string {
  const body = `${url64(JSON.stringify({ alg: algorithm, ...head }))}.${url64(JSON.stringify(claims))}`
  const signature = createSign('sha256').update(body).sign(algorithm === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key)
  return `${body}.${url64(signature)}`
}

export const pushWords = {
  fr: { wrote: "t'a écrit", picture: 'a envoyé une image', file: 'a envoyé un fichier', asks: 'veut devenir ton ami', accepted: 'a accepté ta demande', sealed: 'Nouveau message', wizz: "t'a envoyé un wizz", wizzed: 'a envoyé un wizz', gif: 'a envoyé un GIF', calls: "t'appelle", sound: 'a envoyé un son', group: 'Groupe', tagged: "t'a tagué", replied: "t'a répondu", invite: "t'a envoyé une invitation", inviteTo: (where: string) => `t'invite dans ${where}`, testPush: 'Notifications mobiles actives sur cet appareil.' },
  en: { wrote: 'sent you a message', picture: 'sent a picture', file: 'sent a file', asks: 'wants to be your friend', accepted: 'accepted your request', sealed: 'New message', wizz: 'sent you a nudge', wizzed: 'sent a nudge', gif: 'sent a GIF', calls: 'is calling you', sound: 'sent a sound', group: 'Group', tagged: 'tagged you', replied: 'replied to you', invite: 'sent you an invite', inviteTo: (where: string) => `invited you to ${where}`, testPush: 'Mobile push notifications are working on this device.' },
  es: { wrote: 'te envió un mensaje', picture: 'envió una imagen', file: 'envió un archivo', asks: 'quiere ser tu amigo', accepted: 'aceptó tu solicitud', sealed: 'Nuevo mensaje', wizz: 'te envió un zumbido', wizzed: 'envió un zumbido', gif: 'envió un GIF', calls: 'te está llamando', sound: 'envió un sonido', group: 'Grupo', tagged: 'te mencionó', replied: 'te respondió', invite: 'te envió una invitación', inviteTo: (where: string) => `te invitó a ${where}`, testPush: 'Las notificaciones móviles están activas en este dispositivo.' },
  de: { wrote: 'hat dir geschrieben', picture: 'hat ein Bild gesendet', file: 'hat eine Datei gesendet', asks: 'möchte dein Freund sein', accepted: 'hat deine Anfrage angenommen', sealed: 'Neue Nachricht', wizz: 'hat dich angestupst', wizzed: 'hat angestupst', gif: 'hat ein GIF gesendet', calls: 'ruft dich an', sound: 'hat einen Sound gesendet', group: 'Gruppe', tagged: 'hat dich erwähnt', replied: 'hat dir geantwortet', invite: 'hat dir eine Einladung gesendet', inviteTo: (where: string) => `lädt dich zu ${where} ein`, testPush: 'Mobile Benachrichtigungen sind auf diesem Gerät aktiv.' },
  pt: { wrote: 'enviou uma mensagem', picture: 'enviou uma imagem', file: 'enviou um arquivo', asks: 'quer ser seu amigo', accepted: 'aceitou seu pedido', sealed: 'Nova mensagem', wizz: 'chamou sua atenção', wizzed: 'chamou atenção', gif: 'enviou um GIF', calls: 'está te ligando', sound: 'enviou um som', group: 'Grupo', tagged: 'mencionou você', replied: 'respondeu a você', invite: 'enviou um convite', inviteTo: (where: string) => `convidou você para ${where}`, testPush: 'Notificações móveis ativas neste dispositivo.' },
  ja: { wrote: 'からメッセージが届きました', picture: 'が画像を送信しました', file: 'がファイルを送信しました', asks: 'からフレンド申請が届きました', accepted: 'がフレンド申請を承認しました', sealed: '新しいメッセージ', wizz: 'がウィズを送りました', wizzed: 'がウィズを送りました', gif: 'がGIFを送信しました', calls: 'から着信中', sound: 'がサウンドを送信しました', group: 'グループ', tagged: 'があなたをメンションしました', replied: 'があなたに返信しました', invite: 'が招待を送りました', inviteTo: (where: string) => `が${where}に招待しました`, testPush: 'この端末でモバイル通知が有効です。' },
  'zh-CN': { wrote: '给你发了消息', picture: '发送了一张图片', file: '发送了一个文件', asks: '想加你为好友', accepted: '接受了你的好友请求', sealed: '新消息', wizz: '抖了你一下', wizzed: '发送了震动', gif: '发送了一个 GIF', calls: '正在呼叫你', sound: '发送了一段音效', group: '群组', tagged: '提到了你', replied: '回复了你', invite: '给你发了邀请', inviteTo: (where: string) => `邀请你加入 ${where}`, testPush: '此设备上的移动推送通知已启用。' },
  'zh-TW': { wrote: '傳了訊息給你', picture: '傳送了一張圖片', file: '傳送了一個檔案', asks: '想加你為好友', accepted: '接受了你的好友邀請', sealed: '新訊息', wizz: '震動了你一下', wizzed: '傳送了震動', gif: '傳送了一個 GIF', calls: '正在撥打電話給你', sound: '傳送了一段音效', group: '群組', tagged: '提到了你', replied: '回覆了你', invite: '傳送了邀請給你', inviteTo: (where: string) => `邀請你加入 ${where}`, testPush: '此裝置上的行動推播通知已啟用。' },
  ar: { wrote: 'أرسل لك رسالة', picture: 'أرسل صورة', file: 'أرسل ملفاً', asks: 'يريد إضافتك كصديق', accepted: 'قبل طلب الصداقة', sealed: 'رسالة جديدة', wizz: 'أرسل لك تنبيهاً', wizzed: 'أرسل تنبيهاً', gif: 'أرسل صورة متحركة', calls: 'يتصل بك', sound: 'أرسل صوتاً', group: 'مجموعة', tagged: 'أشار إليك', replied: 'رد عليك', invite: 'أرسل لك دعوة', inviteTo: (where: string) => `دعاك إلى ${where}`, testPush: 'إشعارات الهاتف مفعّلة على هذا الجهاز.' },
}
export const wordsFor = (lang: string): typeof pushWords.en => {
  const low = (lang || 'en').toLowerCase()
  if (low.startsWith('fr')) return pushWords.fr
  if (low.startsWith('es')) return pushWords.es
  if (low.startsWith('de')) return pushWords.de
  if (low.startsWith('pt')) return pushWords.pt
  if (low.startsWith('ja')) return pushWords.ja
  if (low === 'zh-tw' || low.startsWith('zh-tw-') || low === 'zh-hk' || low.startsWith('zh-hk-') || low === 'zh-mo' || low.startsWith('zh-mo-') || low.includes('hant')) return pushWords['zh-TW']
  if (low.startsWith('zh')) return pushWords['zh-CN']
  if (low.startsWith('ar')) return pushWords.ar
  return pushWords.en
}

const FALLBACK_FIRST_MAX = 5_000

export function createPush(config: Config): Push {
  const sessions = new Map<string, ClientHttp2Session>()
  const fallbackFirst = new Set<string>()
  let appleToken = { value: '', at: 0 }
  let googleToken = { value: '', until: 0 }

  function session(address: string): ClientHttp2Session {
    const known = sessions.get(address)
    if (known && !known.closed && !known.destroyed) return known
    const made = connect(address)
    const forget = (): void => { if (sessions.get(address) === made) sessions.delete(address) }
    made.on('error', forget)
    made.on('close', forget)
    made.unref()
    sessions.set(address, made)
    return made
  }

  function appleJwt(apns: NonNullable<Config['apns']>): string {
    // Apple refuses a token older than an hour, and one renewed too often.
    if (Date.now() - appleToken.at > 45 * 60_000) {
      appleToken = { value: signed('ES256', { kid: apns.keyId }, { iss: apns.teamId, iat: Math.floor(Date.now() / 1000) }, apns.key), at: Date.now() }
    }
    return appleToken.value
  }

  function appleOnce(address: string, headers: Record<string, string>, body: string): Promise<{ status: number; reason: string; error?: string }> {
    return new Promise((resolve) => {
      let status = 0
      let said = ''
      let done = false
      const finish = (res: { status: number; reason: string; error?: string }): void => {
        if (done) return
        done = true
        resolve(res)
      }
      try {
        const stream = session(address).request(headers)
        stream.setTimeout(10_000, () => { stream.close(); finish({ status: 0, reason: '', error: 'Apple did not answer' }) })
        stream.on('response', (resHeaders) => { status = Number(resHeaders[':status']) })
        stream.setEncoding('utf8')
        stream.on('data', (chunk: string) => { said += chunk })
        stream.on('error', (error: Error) => finish({ status: 0, reason: '', error: error.message }))
        stream.on('end', () => {
          const reason = (() => { try { return String((JSON.parse(said) as { reason?: string }).reason ?? status) } catch { return String(status) } })()
          finish({ status, reason })
        })
        stream.end(body)
      } catch (error) { finish({ status: 0, reason: '', error: error instanceof Error ? error.message : String(error) }) }
    })
  }

  async function appleRequest(address: string, headers: Record<string, string>, body: string): Promise<{ status: number; reason: string; error?: string }> {
    const first = await appleOnce(address, headers, body)
    // Retry once on transient TLS/HTTP2 connection drop (Zenhook pattern); never retry real APNs verdicts.
    if (first.status !== 0) return first
    sessions.get(address)?.close()
    sessions.delete(address)
    return appleOnce(address, headers, body)
  }

  const isInvalidToken = (status: number, reason: string): boolean =>
    status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' || reason === 'DeviceTokenNotForTopic'

  const isEnvMismatch = (reason: string): boolean =>
    reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic'

  async function appleSend(device: PushDevice, headersFor: (jwt: string) => Record<string, string>, body: string): Promise<{ result: PushResult; why?: string; endpoint?: 'production' | 'sandbox' }> {
    const { apns } = config
    if (!apns) return { result: 'failed', why: 'no Apple key here' }
    const jwt = appleJwt(apns)
    const headers = headersFor(jwt)
    const prodAddr = apns.production ?? 'https://api.push.apple.com'
    const sandAddr = apns.sandbox ?? 'https://api.sandbox.push.apple.com'
    const primaryEp: 'production' | 'sandbox' = device.sandbox ? 'sandbox' : 'production'
    const fallbackEp: 'production' | 'sandbox' = primaryEp === 'production' ? 'sandbox' : 'production'
    const primaryAddr = primaryEp === 'production' ? prodAddr : sandAddr
    const fallbackAddr = fallbackEp === 'production' ? prodAddr : sandAddr
    const hasDistinctFallback = prodAddr !== sandAddr

    // Cached fallback-first shortcut (Zenhook pattern: avoids repeated BadDeviceToken round-trips for dev/TestFlight tokens).
    if (hasDistinctFallback && fallbackFirst.has(device.token)) {
      const fast = await appleRequest(fallbackAddr, headers, body)
      if (fast.status === 200) return { result: 'sent', endpoint: fallbackEp }
      fallbackFirst.delete(device.token)
    }

    const first = await appleRequest(primaryAddr, headers, body)
    if (first.status === 200) return { result: 'sent', endpoint: primaryEp }
    if (first.status === 0) return { result: 'failed', why: first.error || 'Apple did not answer', endpoint: primaryEp }

    // Prod <-> Sandbox automatic fallback before ever declaring a token gone (Zenhook pattern).
    if (hasDistinctFallback && isEnvMismatch(first.reason)) {
      const second = await appleRequest(fallbackAddr, headers, body)
      if (second.status === 200) {
        if (fallbackFirst.size < FALLBACK_FIRST_MAX) fallbackFirst.add(device.token)
        return { result: 'sent', endpoint: fallbackEp }
      }
      if (second.status === 0) return { result: 'failed', why: second.error || 'Apple did not answer', endpoint: fallbackEp }
      if (isInvalidToken(second.status, second.reason)) return { result: 'gone', why: second.reason || first.reason, endpoint: fallbackEp }
      return { result: 'failed', why: second.reason || first.reason, endpoint: fallbackEp }
    }

    return isInvalidToken(first.status, first.reason)
      ? { result: 'gone', why: first.reason, endpoint: primaryEp }
      : { result: 'failed', why: first.reason, endpoint: primaryEp }
  }

  async function apple(device: PushDevice, words: PushWords): Promise<{ result: PushResult; why?: string; endpoint?: 'production' | 'sandbox' }> {
    const { apns } = config
    if (!apns) return { result: 'failed', why: 'no Apple key here' }
    const isCall = words.kind === 'call' || words.key.startsWith('call:')
    // Native PushKit VoIP delivery for incoming calls (strictly calls only, per Apple iOS 13+ CallKit rules).
    // Falls back seamlessly to a time-sensitive APNs alert if VoIP token is absent or rejected.
    if (isCall && device.voipToken) {
      const voipBody = JSON.stringify({ c: seal(device.key, { ...words, kind: 'call' }), voip: 1 })
      const exp = String(Math.floor(Date.now() / 1000) + 30)
      const voipRes = await appleSend(
        { ...device, token: device.voipToken },
        (jwt) => ({
          ':method': 'POST',
          ':path': `/3/device/${device.voipToken}`,
          authorization: `bearer ${jwt}`,
          'apns-topic': `${apns.topic}.voip`,
          'apns-push-type': 'voip',
          'apns-priority': '10',
          'apns-expiration': exp,
          'content-type': 'application/json',
        }),
        voipBody,
      )
      if (voipRes.result === 'sent') return voipRes
    }
    // Apple reads this much: the phone's extension replaces it with what the box says, and a phone without it still rings.
    const badge = typeof words.badge === 'number' && Number.isFinite(words.badge) && words.badge >= 0
      ? Math.floor(words.badge)
      : undefined
    const category = words.key.startsWith('ask:')
      ? 'ROOFTOP_ASK'
      : (words.key.startsWith('dm:') || words.key.startsWith('tag:') || words.key.startsWith('room:'))
        ? 'ROOFTOP_MSG'
        : undefined
    const body = JSON.stringify({
      aps: {
        alert: { title: 'Rooftop', body: wordsFor(device.lang).sealed },
        // An update of what is already shown makes no sound, even on a phone whose extension cannot open the box.
        ...(words.quiet ? { 'interruption-level': 'passive' } : { sound: 'default', ...(isCall ? { 'interruption-level': 'time-sensitive' } : {}) }),
        'mutable-content': 1,
        ...(category ? { category } : {}),
        ...(badge !== undefined ? { badge } : {}),
      },
      c: seal(device.key, words),
      ...(words.key === 'test' ? { test: true } : {}),
    })
    return appleSend(device, (jwt) => ({
      ':method': 'POST', ':path': `/3/device/${device.token}`, authorization: `bearer ${jwt}`,
      'apns-topic': apns.topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': collapse(device, words), 'content-type': 'application/json',
    }), body)
  }

  async function appleClear(device: PushDevice, payload: PushClear): Promise<{ result: PushResult; why?: string; endpoint?: 'production' | 'sandbox' }> {
    const { apns } = config
    if (!apns) return { result: 'failed', why: 'no Apple key here' }
    const badge = Math.min(999, Math.max(0, Math.floor(Number.isFinite(payload.badge) ? payload.badge : 0)))
    const body = JSON.stringify({
      aps: { 'content-available': 1, badge },
      x: sealBox(device.key, { clear: payload.keys }),
    })
    return appleSend(device, (jwt) => ({
      ':method': 'POST',
      ':path': `/3/device/${device.token}`,
      authorization: `bearer ${jwt}`,
      'apns-topic': apns.topic,
      'apns-push-type': 'background',
      'apns-priority': '5',
      'apns-collapse-id': collapseClear(device, payload.keys),
      'content-type': 'application/json',
    }), body)
  }

  async function ensureGoogleToken(fcm: NonNullable<Config['fcm']>): Promise<{ ok: true } | { ok: false; why: string }> {
    if (Date.now() <= googleToken.until) return { ok: true }
    const now = Math.floor(Date.now() / 1000)
    const tokenUrl = fcm.tokenUrl ?? 'https://oauth2.googleapis.com/token'
    const assertion = signed('RS256', { typ: 'JWT' }, { iss: fcm.clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: tokenUrl, iat: now, exp: now + 3600 }, fcm.privateKey)
    const answer = await fetch(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(10_000) })
    if (!answer.ok) return { ok: false, why: `Google refused the key: ${answer.status}` }
    googleToken = { value: (await answer.json() as { access_token: string }).access_token, until: Date.now() + 50 * 60_000 }
    return { ok: true }
  }

  async function google(device: PushDevice, words: PushWords): Promise<{ result: PushResult; why?: string }> {
    const { fcm } = config
    if (!fcm) return { result: 'failed', why: 'no Google key here' }
    try {
      const tok = await ensureGoogleToken(fcm)
      if (!tok.ok) return { result: 'failed', why: tok.why }
      // Only data, so the app itself draws what the box says. High priority: a conversation, not a newsletter.
      // `q`: a quiet update, said outside the box too (nothing personal), so a phone that cannot open it stays quiet.
      const answer = await fetch(fcm.sendUrl ?? `https://fcm.googleapis.com/v1/projects/${fcm.projectId}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${googleToken.value}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token: device.token, data: { c: seal(device.key, words), ...(words.quiet ? { q: '1' } : {}) }, android: { priority: 'HIGH', ttl: words.key.startsWith('call:') ? '45s' : '86400s', collapse_key: collapse(device, words) } } }),
        signal: AbortSignal.timeout(10_000),
      })
      if (answer.ok) return { result: 'sent' }
      const said = await answer.text()
      return answer.status === 404 || /UNREGISTERED|registration token/i.test(said) ? { result: 'gone', why: 'UNREGISTERED' } : { result: 'failed', why: `${answer.status}` }
    } catch (error) { return { result: 'failed', why: error instanceof Error ? error.message : String(error) } }
  }

  async function googleClear(device: PushDevice, payload: PushClear): Promise<{ result: PushResult; why?: string }> {
    const { fcm } = config
    if (!fcm) return { result: 'failed', why: 'no Google key here' }
    try {
      const tok = await ensureGoogleToken(fcm)
      if (!tok.ok) return { result: 'failed', why: tok.why }
      // Put sealed clear payload under `x` (never `c`) so older APKs that only read `data.c` stay silent no-ops.
      const answer = await fetch(fcm.sendUrl ?? `https://fcm.googleapis.com/v1/projects/${fcm.projectId}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${googleToken.value}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token: device.token, data: { x: sealBox(device.key, { clear: payload.keys }) }, android: { priority: 'HIGH', ttl: '3600s', collapse_key: collapseClear(device, payload.keys) } } }),
        signal: AbortSignal.timeout(10_000),
      })
      if (answer.ok) return { result: 'sent' }
      const said = await answer.text()
      return answer.status === 404 || /UNREGISTERED|registration token/i.test(said) ? { result: 'gone', why: 'UNREGISTERED' } : { result: 'failed', why: `${answer.status}` }
    } catch (error) { return { result: 'failed', why: error instanceof Error ? error.message : String(error) } }
  }

  return {
    send: (device, words) => (device.platform === 'ios' ? apple(device, words) : google(device, words)),
    clear: (device, payload) => (device.platform === 'ios' ? appleClear(device, payload) : googleClear(device, payload)),
  }
}

/** From the settings of the server: what is missing just cannot be reached. */
export function pushFromSettings(env: Record<string, string | undefined> = process.env): Push {
  const config: Config = {}
  try {
    if (env.ROOFTOP_APNS_KEY_ID && env.ROOFTOP_APNS_TEAM_ID && env.ROOFTOP_APNS_KEY_FILE) {
      config.apns = { keyId: env.ROOFTOP_APNS_KEY_ID, teamId: env.ROOFTOP_APNS_TEAM_ID, key: readFileSync(env.ROOFTOP_APNS_KEY_FILE, 'utf8'), topic: env.ROOFTOP_APNS_TOPIC || 'gg.rooftop.Rooftop' }
    }
    if (env.ROOFTOP_FCM_FILE) {
      const account = JSON.parse(readFileSync(env.ROOFTOP_FCM_FILE, 'utf8')) as { project_id: string; client_email: string; private_key: string }
      config.fcm = { projectId: account.project_id, clientEmail: account.client_email, privateKey: account.private_key }
    }
  } catch (error) { console.error('[rooftop] the push keys could not be read:', error instanceof Error ? error.message : error) }
  return createPush(config)
}
