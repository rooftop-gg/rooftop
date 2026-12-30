/** One email through Resend (`RESEND_API_KEY`), and what it refused. */
export type SentMail = { ok: true } | { ok: false; code: string; invalidRecipient?: boolean }

export async function sendWithResend(mail: { from: string; replyTo?: string; to: string; subject: string; text: string; html: string }): Promise<SentMail> {
  const { from, replyTo, to, subject, text, html } = mail
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${(process.env.RESEND_API_KEY ?? '').trim()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, ...(replyTo ? { reply_to: replyTo } : {}), to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10_000),
    })
    if (res.ok) return { ok: true }
    let errName = ''
    let errMsg = ''
    try {
      const payload = (await res.json()) as { name?: unknown; message?: unknown }
      if (typeof payload?.name === 'string') errName = payload.name.replace(/[^a-z0-9_.-]/gi, '').slice(0, 48)
      if (typeof payload?.message === 'string') errMsg = payload.message
    } catch { /* ignore */ }
    if (res.status === 422 && errName === 'validation_error' && /\bto\b|recipient|invalid\s+`?to`?|email\s+address/i.test(errMsg)) {
      return { ok: false, code: 'http_422_invalid_to', invalidRecipient: true }
    }
    return { ok: false, code: errName ? `http_${res.status}_${errName}` : `http_${res.status}` }
  } catch {
    return { ok: false, code: 'network_error' }
  }
}
