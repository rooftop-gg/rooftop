/** Localized Rooftop OTP verification email across all 11 supported app languages. */

export type MailLocale = 'fr' | 'en' | 'es' | 'es-419' | 'pt' | 'pt-PT' | 'de' | 'ja' | 'zh-CN' | 'zh-TW' | 'ar'

interface OtpMailCopy {
  readonly subject: (code: string) => string
  readonly intro: string
  readonly expiry: string
  readonly ignore: string
}

const COPY: Record<MailLocale, OtpMailCopy> = {
  fr: {
    subject: (c) => `${c} · Ton code Rooftop`,
    intro: 'Voici ton code de connexion Rooftop :',
    expiry: 'Valable 10 minutes.',
    ignore: "Si tu n'es pas à l'origine de cette demande, ignore cet e-mail.",
  },
  en: {
    subject: (c) => `${c} · Your Rooftop code`,
    intro: 'Here is your Rooftop sign-in code:',
    expiry: 'Valid for 10 minutes.',
    ignore: "If you didn't request this, you can ignore this email.",
  },
  es: {
    subject: (c) => `${c} · Tu código de Rooftop`,
    intro: 'Aquí tienes tu código para entrar en Rooftop:',
    expiry: 'Válido durante 10 minutos.',
    ignore: 'Si no has pedido este código, ignora este correo.',
  },
  'es-419': {
    subject: (c) => `${c} · Tu código de Rooftop`,
    intro: 'Este es tu código para entrar a Rooftop:',
    expiry: 'Válido por 10 minutos.',
    ignore: 'Si no pediste este código, ignora este correo.',
  },
  pt: {
    subject: (c) => `${c} · Seu código Rooftop`,
    intro: 'Aqui está seu código para entrar no Rooftop:',
    expiry: 'Válido por 10 minutos.',
    ignore: 'Se você não pediu este código, ignore este e-mail.',
  },
  'pt-PT': {
    subject: (c) => `${c} · O teu código Rooftop`,
    intro: 'Aqui está o teu código para entrar no Rooftop:',
    expiry: 'Válido durante 10 minutos.',
    ignore: 'Se não pediste este código, ignora este e-mail.',
  },
  de: {
    subject: (c) => `${c} · Dein Rooftop-Code`,
    intro: 'Hier ist dein Anmeldecode für Rooftop:',
    expiry: '10 Minuten gültig.',
    ignore: 'Falls du diesen Code nicht angefordert hast, ignoriere diese E-Mail.',
  },
  ja: {
    subject: (c) => `${c} · Rooftop ログインコード`,
    intro: 'Rooftop のログインコードです：',
    expiry: '有効期限は10分間です。',
    ignore: '心当たりがない場合は、このメールを無視してください。',
  },
  'zh-CN': {
    subject: (c) => `${c} · Rooftop 登录验证码`,
    intro: '你的 Rooftop 登录验证码如下：',
    expiry: '10 分钟内有效。',
    ignore: '如果这不是你本人的操作，请忽略此邮件。',
  },
  'zh-TW': {
    subject: (c) => `${c} · Rooftop 登入驗證碼`,
    intro: '你的 Rooftop 登入驗證碼如下：',
    expiry: '有效期限為 10 分鐘。',
    ignore: '如果這不是你本人的操作，請忽略這封電子郵件。',
  },
  ar: {
    subject: (c) => `${c} · رمز الدخول إلى Rooftop`,
    intro: 'إليك رمز تسجيل الدخول إلى Rooftop:',
    expiry: 'صالح لمدة 10 دقائق.',
    ignore: 'إذا لم تطلب هذا الرمز، يمكنك تجاهل هذا البريد الإلكتروني.',
  },
}

export function parseMailLocale(raw: string | null | undefined): MailLocale {
  const code = String(raw ?? '').trim().toLowerCase().replaceAll('_', '-')
  if (!code) return 'fr'
  if (code.startsWith('es-') && code !== 'es-es' && !code.startsWith('es-es-')) return 'es-419'
  if (code === 'pt-pt' || code.startsWith('pt-pt-')) return 'pt-PT'
  if (
    code === 'zh-tw'
    || code.startsWith('zh-tw-')
    || code === 'zh-hk'
    || code.startsWith('zh-hk-')
    || code === 'zh-mo'
    || code.startsWith('zh-mo-')
    || code === 'zh-hant'
    || code.startsWith('zh-hant-')
  ) {
    return 'zh-TW'
  }
  if (
    code === 'zh'
    || code === 'zh-cn'
    || code.startsWith('zh-cn-')
    || code === 'zh-hans'
    || code.startsWith('zh-hans-')
    || code === 'zh-sg'
    || code.startsWith('zh-sg-')
  ) {
    return 'zh-CN'
  }
  const two = code.slice(0, 2)
  if (two === 'fr' || two === 'en' || two === 'es' || two === 'pt' || two === 'de' || two === 'ja' || two === 'ar') {
    return two
  }
  return 'en'
}

export function renderOtpEmail(code: string, locale: MailLocale): { subject: string; text: string; html: string } {
  const copy = COPY[locale] ?? COPY.en
  const subject = copy.subject(code)
  const text = `${copy.intro}\n\n${code}\n\n${copy.expiry} ${copy.ignore}`
  const isRtl = locale === 'ar'
  const dirAttr = isRtl ? ' dir="rtl"' : ''
  const alignCss = isRtl ? ';text-align:right' : ''
  // Keep digits contiguous and LTR in HTML (visual spacing comes from CSS letter-spacing) so Gmail/Android
  // notification OTP parsers and double-tap selection always capture all 6 digits cleanly.
  const html = `<div${dirAttr} style="font-family:Inter,'Noto Sans Arabic',system-ui,-apple-system,sans-serif;background:#0A0A0C;color:#F7F7FA;padding:32px;border-radius:14px;max-width:420px;margin:0 auto;border:1px solid #22222E${alignCss}">
  <p dir="ltr" style="margin:0 0 14px;font-size:13px;letter-spacing:0.12em;text-transform:uppercase;color:#9E92FF;font-weight:800${alignCss}">ROOFTOP<span style="color:#F7F7FA">.GG</span></p>
  <p style="margin:0 0 18px;font-size:15px;line-height:1.45;color:#C6C6D2">${copy.intro}</p>
  <p dir="ltr" style="margin:0 0 20px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:32px;letter-spacing:0.22em;font-weight:700;color:#FFFFFF;background:#131317;border:1px solid #2A2A38;padding:16px 20px;border-radius:10px;text-align:center">${code}</p>
  <p style="margin:0 0 6px;font-size:12.5px;color:#A2A2B2">${copy.expiry}</p>
  <p style="margin:0;font-size:12px;color:#78788A">${copy.ignore}</p>
</div>`
  return { subject, text, html }
}
