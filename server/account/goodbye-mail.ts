/**
 * The one email someone gets after deleting their account without saying why: plain words from a person, a reply is the
 * answer. It goes only where `ROOFTOP_GOODBYE_FROM` and `RESEND_API_KEY` are set (the hosted service).
 */
import { scrubSensitiveText } from '../services/zenhook'
import type { MailLocale } from './otp-mail'

/** The subject, then the paragraphs before the name. */
const COPY: Record<MailLocale, readonly [subject: string, hello: string, done: string, ask: string, only: string]> = {
  fr: [
    'Ton compte Rooftop est supprimé',
    'Salut,',
    "C'est fait, ton compte est supprimé.",
    "Tu peux me dire ce qui ne t'a pas plu ? Réponds juste à cet email, même en une phrase. Je lis tout.",
    "C'est le seul message que tu recevras. Merci d'avoir essayé Rooftop.",
  ],
  en: [
    'Your Rooftop account is deleted',
    'Hi,',
    "It's done, your account is deleted.",
    "Could you tell me what you didn't like? Just reply to this email, even in one sentence. I read everything.",
    "This is the only message you'll get. Thanks for trying Rooftop.",
  ],
  es: [
    'Tu cuenta de Rooftop se ha eliminado',
    'Hola:',
    'Ya está, tu cuenta se ha eliminado.',
    '¿Me cuentas qué no te gustó? Responde a este correo, aunque sea con una frase. Lo leo todo.',
    'Este es el único mensaje que recibirás. Gracias por probar Rooftop.',
  ],
  'es-419': [
    'Tu cuenta de Rooftop se eliminó',
    'Hola:',
    'Listo, tu cuenta se eliminó.',
    '¿Me cuentas qué no te gustó? Responde a este correo, aunque sea con una frase. Leo todo.',
    'Este es el único mensaje que recibirás. Gracias por probar Rooftop.',
  ],
  pt: [
    'Sua conta do Rooftop foi excluída',
    'Oi,',
    'Pronto, sua conta foi excluída.',
    'Pode me contar do que você não gostou? É só responder a este e-mail, mesmo com uma frase. Eu leio tudo.',
    'Esta é a única mensagem que você vai receber. Obrigado por experimentar o Rooftop.',
  ],
  'pt-PT': [
    'A tua conta Rooftop foi eliminada',
    'Olá,',
    'Já está, a tua conta foi eliminada.',
    'Podes dizer-me do que não gostaste? Basta responderes a este e-mail, mesmo que seja só uma frase. Leio tudo.',
    'Esta é a única mensagem que vais receber. Obrigado por teres experimentado o Rooftop.',
  ],
  de: [
    'Dein Rooftop-Konto ist gelöscht',
    'Hallo,',
    'Erledigt, dein Konto ist gelöscht.',
    'Magst du mir sagen, was dir nicht gefallen hat? Antworte einfach auf diese E-Mail, auch nur mit einem Satz. Ich lese alles.',
    'Das ist die einzige Nachricht, die du bekommst. Danke, dass du Rooftop ausprobiert hast.',
  ],
  ja: [
    'Rooftopのアカウントを削除しました',
    'こんにちは。',
    'アカウントの削除が完了しました。',
    'よろしければ、合わなかった点を教えてください。このメールにひとこと返信していただくだけで大丈夫です。すべて読んでいます。',
    'お送りするのはこのメール1通だけです。Rooftopを試していただき、ありがとうございました。',
  ],
  'zh-CN': [
    '你的 Rooftop 账号已删除',
    '你好：',
    '你的账号已经删除了。',
    '能告诉我你不喜欢哪里吗？直接回复这封邮件就行，一句话也可以。每封我都会看。',
    '你只会收到这一封邮件。谢谢你试用 Rooftop。',
  ],
  'zh-TW': [
    '你的 Rooftop 帳號已刪除',
    '你好：',
    '你的帳號已經刪除了。',
    '能告訴我你不喜歡哪裡嗎？直接回覆這封信就行，一句話也可以。每封我都會看。',
    '你只會收到這一封信。謝謝你試用 Rooftop。',
  ],
  ar: [
    'تم حذف حسابك على Rooftop',
    'مرحبًا،',
    'تم الأمر، حُذف حسابك.',
    'هل يمكنك أن تخبرني بما لم يعجبك؟ يكفي أن ترد على هذه الرسالة ولو بجملة واحدة. أقرأ كل الردود.',
    'هذه هي الرسالة الوحيدة التي ستصلك. شكرًا لأنك جربت Rooftop.',
  ],
}

export function renderGoodbyeEmail(locale: MailLocale): { subject: string; text: string; html: string } {
  const [subject, ...words] = COPY[locale] ?? COPY.en
  const lines = [...words, 'Heri']
  const rtl = locale === 'ar' ? ' dir="rtl" style="text-align:right"' : ''
  return { subject, text: lines.join('\n\n'), html: `<div lang="${locale}"${rtl}>\n${lines.map((line) => `  <p>${line}</p>`).join('\n')}\n</div>` }
}

/** Who writes it (`Name <address>`, or the address alone), and who the reply goes to; nothing when it cannot be sent. */
export function goodbyeFrom(): string {
  const from = (process.env.ROOFTOP_GOODBYE_FROM ?? '').trim()
  return (process.env.RESEND_API_KEY ?? '').trim() && /^(?:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|[^@<>\r\n]+ <[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>)$/.test(from) ? from : ''
}

/** What may be ticked in the window of the deletion, as the team reads it. */
const REASONS: Readonly<Record<string, string>> = {
  friends: "My friends aren't here",
  bugs: 'Bugs',
  complicated: 'Too complicated',
  missing: 'A feature is missing',
  trying: 'I was just trying it out',
}
const MOST_WHY = 500

/** The answer in readable words, each reason once; empty when nothing was answered. What is not understood is left out. */
export function goodbyeAnswer(body: Record<string, unknown>): string {
  const given: unknown[] = Array.isArray(body.reasons) ? body.reasons : []
  const why = typeof body.why === 'string' ? body.why.trim().slice(0, MOST_WHY) : ''
  return [Object.keys(REASONS).filter((code) => given.includes(code)).map((code) => REASONS[code]).join(', '), why].filter(Boolean).join('\n\n')
}

export interface GoodbyeAccountContext {
  spaces?: number
  friends?: number
  hadVoice?: boolean
  client?: string
  audioIncidents?: readonly string[]
}

export interface GoodbyeReport {
  text: string
  version: string
  platform: string
  diagnostics: string
}

const MOST_CLIENT_DIAG = 2000

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripIdentityLiterals(raw: string, redact: readonly (string | null | undefined)[]): string {
  let out = raw
  for (const val of redact) {
    const clean = (val ?? '').trim()
    if (clean.length < 3) continue
    out = out.replace(new RegExp(escapeRegExp(clean), 'gi'), '<redacted>')
  }
  return out
}

/**
 * Builds an anonymous, zero-PII diagnostic snapshot for a deleted account's Goodbye feedback.
 * Strips emails, handles, account IDs, tokens, IPs, and OS home paths from every field.
 */
export function buildGoodbyeReport(input: {
  text: string
  ageDays: number
  device: { kind: string; os?: string; browser?: string; version?: string }
  body: Record<string, unknown>
  context?: GoodbyeAccountContext | null
  redact?: readonly (string | null | undefined)[]
}): GoodbyeReport {
  const redact = input.redact ?? []
  const bodyVer = typeof input.body.version === 'string' ? input.body.version.trim().replace(/^v/i, '').replace(/[^0-9.a-zA-Z_-]/g, '').slice(0, 24) : ''
  const version = bodyVer || (input.device.version ?? '').trim().replace(/^v/i, '').slice(0, 24)
  const fallbackPlatform = [input.device.kind, input.device.os, input.device.browser].filter(Boolean).join(' · ')
  const rawPlat = typeof input.body.platform === 'string' ? input.body.platform.trim().slice(0, 48) : ''
  const platform = stripIdentityLiterals(scrubSensitiveText(rawPlat || fallbackPlatform, 48), redact)

  const lines: string[] = [
    `account_age_days=${Math.max(0, Math.floor(input.ageDays))}`,
    ...(platform ? [`platform=${platform}`] : []),
    ...(version ? [`version=${version}`] : []),
  ]
  const ctx = input.context
  if (ctx) {
    if (ctx.client) {
      const cleanClient = stripIdentityLiterals(scrubSensitiveText(ctx.client, 64), redact)
      if (cleanClient) lines.push(`last_client=${cleanClient}`)
    }
    if (typeof ctx.spaces === 'number') lines.push(`spaces=${Math.max(0, Math.floor(ctx.spaces))}`)
    if (typeof ctx.friends === 'number') lines.push(`friends=${Math.max(0, Math.floor(ctx.friends))}`)
    if (typeof ctx.hadVoice === 'boolean') lines.push(`had_voice=${String(ctx.hadVoice)}`)
    if (ctx.audioIncidents && ctx.audioIncidents.length > 0) {
      const kinds = ctx.audioIncidents
        .map((k) => k.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40))
        .filter(Boolean)
        .slice(0, 10)
      if (kinds.length > 0) lines.push(`audio_incidents=${kinds.join(',')}`)
    }
  }
  const rawDiag = typeof input.body.diag === 'string' ? input.body.diag.trim().slice(0, MOST_CLIENT_DIAG) : ''
  if (rawDiag) {
    const cleanedLines = rawDiag
      .split(/\r?\n/)
      .map((line) => stripIdentityLiterals(scrubSensitiveText(line, 240), redact))
      .filter(Boolean)
      .slice(0, 20)
    if (cleanedLines.length > 0) {
      lines.push('--- client diagnostics ---')
      lines.push(...cleanedLines)
    }
  }
  return {
    text: input.text,
    version,
    platform,
    diagnostics: lines.join('\n'),
  }
}
