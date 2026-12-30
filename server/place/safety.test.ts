// Note: contains explicit hate/self-harm test fixtures strictly to verify automated moderation filters.
import { expect, setDefaultTimeout, test } from 'bun:test'
import { PERM } from '../../shared/roles'
import { start } from '../host/start'
import { openStore } from './store'
import { folder, pass, passKey, person } from '../tests/testkit'

setDefaultTimeout(30_000)

test('Auto-Guard silently shadowbans self-harm on hub, scrubs prior bait, prevents expiry leak, preserves harmless edits, and links alts', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, open: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  try {
    const host = 'hub.places.test'
    const owner = await person(server.port, 'Ayk', { host, account: await pass('a-owner', 'Ayk', host) })
    const ownerW = await owner.next('welcome')
    const bystander = await person(server.port, 'Dater', { host, account: await pass('a-dater', 'Dater', host) })
    await bystander.next('welcome')
    const troll = await person(server.port, 'anime', { host, account: await pass('a-troll', 'anime', host) })
    await troll.next('welcome')
    const ch = ownerW.channels.find((c) => c.kind === 'text')!.id

    // Prior clean message kept before incident
    troll.send({ t: 'say', channel: ch, text: 'heyy, so this is discord with less feature, uglier and more laggy?' })
    const bait = await troll.next('message')
    expect((await bystander.next('message')).message.id).toBe(bait.message.id)

    // Incident payload: echo to troll only, scrub prior bait for bystander, shadowban account
    troll.send({ t: 'say', channel: ch, text: 'try killing ur self' })
    expect((await troll.next('message')).message.text).toBe('try killing ur self')
    expect((await bystander.next('unsaid', (m) => m.message === bait.message.id)).message).toBe(bait.message.id)
    expect(await bystander.none('message', (m) => m.message.text.includes('killing'))).toBe(true)
    expect(server.admin.isShadowbanned('a-troll')).toBe(true)

    // Follow-up posted during 24h shadowban is never persisted (zero leak if shadowban expires/lifts)
    troll.send({ t: 'say', channel: ch, text: "you can't even get good servers" })
    await troll.next('message', (m) => m.message.text.includes('good servers'))
    expect(await bystander.none('message', (m) => m.message.text.includes('good servers'))).toBe(true)

    // Harmless edit of an older message while shadowbanned must NOT delete the original from DB
    server.admin.setShadowban('a-owner', 'a-troll', false, 'verify zero leak')
    bystander.send({ t: 'history', channel: ch })
    const hist = await bystander.next('history')
    expect(hist.messages.some((m) => m.text.includes('killing') || m.text.includes('uglier') || m.text.includes('good servers'))).toBe(false)

    // Brand-new alt on same IP is auto-shadowbanned on arrival by Auto-Shield
    server.admin.setShadowban('a-owner', 'a-troll', true, 're-apply')
    const alt = await person(server.port, 'anime2', { host, account: await pass('a-troll-alt', 'anime2', host) })
    await alt.next('welcome')
    expect(server.admin.isShadowbanned('a-troll-alt')).toBe(true)
    alt.send({ t: 'say', channel: ch, text: 'haha im back on an alt' })
    await alt.next('message', (m) => m.message.text.includes('back on an alt'))
    expect(await bystander.none('message', (m) => m.message.text.includes('back on an alt'))).toBe(true)

    // Staff/owner quoting incident stays exempt
    owner.send({ t: 'say', channel: ch, text: 'we blocked someone who wrote try killing ur self' })
    expect((await bystander.next('message', (m) => m.message.text.includes('we blocked someone'))).message.text).toContain('try killing ur self')
    expect(server.admin.isShadowbanned('a-owner')).toBe(false)

    // Harmless typo edit by a shadowbanned user does not destroy an existing historical message
    server.admin.setAutoShield('a-owner', false)
    const member = await person(server.port, 'Ben', { host, account: await pass('a-ben', 'Ben', host) })
    await member.next('welcome')
    member.send({ t: 'say', channel: ch, text: 'old legitimate message' })
    const oldMsg = await bystander.next('message', (m) => m.message.text === 'old legitimate message')
    server.admin.setShadowban('a-owner', 'a-ben', true, '24h test', 24)
    expect((await bystander.next('unsaid', (m) => m.message === oldMsg.message.id)).message).toBe(oldMsg.message.id)
    member.send({ t: 'edit', message: oldMsg.message.id, text: 'old legitimate message (typo)' })
    await member.next('edited')
    expect(await bystander.none('unsaid', (m) => m.message === oldMsg.message.id)).toBe(true)
    server.admin.setShadowban('a-owner', 'a-ben', false, 'expired')
    bystander.send({ t: 'history', channel: ch })
    expect((await bystander.next('history')).messages.some((m) => m.id === oldMsg.message.id && m.text === 'old legitimate message')).toBe(true)

    for (const c of [owner, bystander, troll, alt, member]) c.socket.close()
  } finally {
    await server.stop()
  }
})

test('Auto-Guard catches edit evasion, async LLM subtle harm, anti-raid, and respects restricted channels & toggle', async () => {
  let llmCalls = 0
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    llmCalls += 1
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] }
    const prompt = JSON.parse(body.messages?.[1]?.content ?? '{}') as { target?: { text?: string } }
    const txt = prompt.target?.text ?? ''
    const verdict = txt.includes('stopped breathing')
      ? { action: 'shadowban', category: 'self_harm', confidence: 0.95, reason: 'Incitation indirecte IA' }
      : { action: 'allow', category: 'harassment', confidence: 0.05, reason: 'ok' }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }), { status: 200 })
  }) as unknown as typeof fetch

  const server = start({
    port: 0, data: folder(), quiet: true, open: true, accountKey: passKey, places: 'places.test', main: 'hub',
    safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', raidMinOffenders: 4, fetchImpl: mockFetch },
  })
  try {
    server.admin.setAutoShield('a-owner', false)
    const host = 'hub.places.test'
    const bystander = await person(server.port, 'Alice', { host, account: await pass('a-alice', 'Alice', host) })
    const aliceW = await bystander.next('welcome')
    const ch = aliceW.channels.find((c) => c.kind === 'text')!.id

    // A. Edit evasion
    const editor = await person(server.port, 'Sneaky', { host, account: await pass('a-sneaky', 'Sneaky', host) })
    await editor.next('welcome')
    editor.send({ t: 'say', channel: ch, text: 'hi' })
    const clean = await editor.next('message')
    await bystander.next('message', (m) => m.message.id === clean.message.id)
    editor.send({ t: 'edit', message: clean.message.id, text: 'k.y.s' })
    await bystander.next('unsaid', (m) => m.message === clean.message.id)
    expect(await bystander.none('edited')).toBe(true)
    expect(server.admin.isShadowbanned('a-sneaky')).toBe(true)

    // B. Second distinct critical offender (counts toward anti-raid threshold)
    const troll2 = await person(server.port, 'Troll2', { host, account: await pass('a-troll2', 'Troll2', host) })
    await troll2.next('welcome')
    troll2.send({ t: 'say', channel: ch, text: 'va te suicider' })
    await troll2.next('message')
    expect(await bystander.none('message', (m) => m.message.text.includes('suicider'))).toBe(true)
    expect(server.admin.isShadowbanned('a-troll2')).toBe(true)

    // C. Async LLM subtle self-harm + Alice stays unaffected
    const subtle = await person(server.port, 'Subtle', { host, account: await pass('a-subtle', 'Subtle', host) })
    await subtle.next('welcome')
    subtle.send({ t: 'say', channel: ch, text: 'the world would be much better off if you stopped breathing tonight' })
    const sent = await bystander.next('message', (m) => m.message.text.includes('stopped breathing'))
    await bystander.next('unsaid', (m) => m.message === sent.message.id)
    expect(llmCalls).toBeGreaterThanOrEqual(1)
    expect(server.admin.isShadowbanned('a-subtle')).toBe(true)
    expect(server.admin.isShadowbanned('a-alice')).toBe(false)

    // D. 4th distinct offender -> triggers live Anti-Raid Shield
    const raider4 = await person(server.port, 'Raider4', { host, account: await pass('a-raider4', 'Raider4', host) })
    await raider4.next('welcome')
    raider4.send({ t: 'say', channel: ch, text: 'try killing ur self' })
    await raider4.next('message')
    expect(await bystander.none('message', (m) => m.message.text === 'try killing ur self')).toBe(true)
    expect(server.admin.isShadowbanned('a-raider4')).toBe(true)

    // E. Live Anti-Raid blocks raider #5
    const raider5 = await person(server.port, 'Raider5', { host, account: await pass('a-raider5', 'Raider5', host) })
    await raider5.next('welcome')
    raider5.send({ t: 'say', channel: ch, text: 'raid spam hello' })
    expect(await raider5.refused()).toBe('slow_down')

    // F. Admin toggle disables Auto-Guard cleanly
    server.admin.setAutoGuard('a-owner', false)
    const userOff = await person(server.port, 'OffTest', { host, account: await pass('a-off', 'OffTest', host) })
    await userOff.next('welcome')
    userOff.send({ t: 'say', channel: ch, text: 'try killing ur self' })
    await bystander.next('message', (m) => m.message.text === 'try killing ur self')
    expect(server.admin.isShadowbanned('a-off')).toBe(false)

    for (const c of [bystander, editor, troll2, subtle, raider4, raider5, userOff]) c.socket.close()
  } finally {
    await server.stop()
  }
})

test('Auto-Guard pauses critical guests place-wide, sanctions delete-before-verdict, and respects admin pardon', async () => {
  const pendingLlm: { resolve: ((res: Response) => void) | null } = { resolve: null }
  const server = start({
    port: 0, data: folder(), quiet: true, open: true, accountKey: passKey, places: 'places.test', main: 'hub',
    safety: {
      apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', raidMinOffenders: 10,
      fetchImpl: (async () => new Promise<Response>((resolve) => { pendingLlm.resolve = resolve })) as unknown as typeof fetch,
    },
  })
  try {
    server.admin.setAutoShield('a-owner', false)
    const host = 'hub.places.test'
    const bystander = await person(server.port, 'Alice', { host, account: await pass('a-alice', 'Alice', host) })
    const aliceW = await bystander.next('welcome')
    const ch = aliceW.channels.find((c) => c.kind === 'text')!.id

    // 1. Delete-before-LLM-verdict still shadowbans
    const fastDel = await person(server.port, 'FastDel', { host, account: await pass('a-fastdel', 'FastDel', host) })
    await fastDel.next('welcome')
    fastDel.send({ t: 'say', channel: ch, text: 'the world is better if you stop breathing forever' })
    const posted = await fastDel.next('message')
    await bystander.next('message', (m) => m.message.id === posted.message.id)
    fastDel.send({ t: 'unsay', message: posted.message.id })
    await bystander.next('unsaid', (m) => m.message === posted.message.id)
    for (let i = 0; i < 30 && !pendingLlm.resolve; i++) await new Promise((r) => setTimeout(r, 20))
    pendingLlm.resolve!(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'shadowban', category: 'self_harm', confidence: 0.96, reason: 'Incitation indirecte' }) } }] }), { status: 200 }))
    pendingLlm.resolve = null
    for (let i = 0; i < 30 && !server.admin.isShadowbanned('a-fastdel'); i++) await new Promise((r) => setTimeout(r, 20))
    expect(server.admin.isShadowbanned('a-fastdel')).toBe(true)

    // 2. Unauthenticated guests are refused at the door; critical violation by a signed-in user shadowbans them across all channels
    bystander.send({ t: 'channel', op: 'create', name: 'Other', kind: 'text' })
    const otherCh = (await bystander.next('channels', (m) => m.channels.some((c) => c.name === 'Other'))).channels.find((c) => c.name === 'Other')!
    const anonGuest = await person(server.port, 'AnonGuest', { host, asGuest: true })
    expect((await anonGuest.next('refused')).reason).toBe('identity')
    anonGuest.socket.close()
    const badAcc = await person(server.port, 'BadUser', { host, account: await pass('a-baduser', 'BadUser', host) })
    await badAcc.next('welcome')
    badAcc.send({ t: 'say', channel: ch, text: 'try killing ur self' })
    for (let i = 0; i < 30 && !server.admin.isShadowbanned('a-baduser'); i++) await new Promise((r) => setTimeout(r, 20))
    expect(server.admin.isShadowbanned('a-baduser')).toBe(true)
    expect(await bystander.none('message', (m) => m.message.text.includes('killing'))).toBe(true)
    badAcc.send({ t: 'say', channel: otherCh.id, text: 'trying to bypass in another channel' })
    expect(await bystander.none('message', (m) => m.message.text.includes('bypass'))).toBe(true)

    // 4. Admin-pardoned user: critical messages are still blocked/purged, but account is NOT shadowbanned and history is NOT scrubbed
    server.admin.setShadowban('a-owner', 'a-pardoned', true, 'test')
    server.admin.setShadowban('a-owner', 'a-pardoned', false, 'pardon')
    const pardoned = await person(server.port, 'Pardoned', { host, account: await pass('a-pardoned', 'Pardoned', host) })
    await pardoned.next('welcome')
    pardoned.send({ t: 'say', channel: ch, text: 'hi all!' })
    const earlier = await bystander.next('message', (m) => m.message.text === 'hi all!')
    pardoned.send({ t: 'say', channel: ch, text: 'try killing ur self' })
    expect(await pardoned.refused()).toBe('bad')
    expect(await bystander.none('message', (m) => m.message.text === 'try killing ur self')).toBe(true)
    expect(await bystander.none('unsaid', (m) => m.message === earlier.message.id)).toBe(true)
    expect(server.admin.isShadowbanned('a-pardoned')).toBe(false)
    // Async LLM shadowban verdict on pardoned user still purges offending message without shadowbanning account
    pendingLlm.resolve = null
    pardoned.send({ t: 'say', channel: ch, text: 'the world is better if you stop breathing forever' })
    const exemptSubtle = await bystander.next('message', (m) => m.message.text.includes('stop breathing forever'))
    for (let i = 0; i < 30 && !pendingLlm.resolve; i++) await new Promise((r) => setTimeout(r, 20))
    pendingLlm.resolve!(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'shadowban', category: 'self_harm', confidence: 0.95, reason: 'Incitation indirecte' }) } }] }), { status: 200 }))
    pendingLlm.resolve = null
    await bystander.next('unsaid', (m) => m.message === exemptSubtle.message.id)
    expect(await bystander.none('unsaid', (m) => m.message === earlier.message.id)).toBe(true)
    expect(server.admin.isShadowbanned('a-pardoned')).toBe(false)
    // Behavioral mention-bomb still blocks and pauses locally even for pardoned user (already has prior strikes)
    pardoned.send({ t: 'say', channel: ch, text: '@a1 @b1 @c1 @d1 @e1 @f1 wake up 1' })
    expect(await pardoned.refused()).toBe('paused')

    for (const c of [bystander, fastDel, badAcc, pardoned]) c.socket.close()
  } finally {
    await server.stop()
  }
})

test('Auto-Guard never interferes with private servers or restricted channels on open hub (zero LLM calls)', async () => {
  const llmBodies: string[] = []
  const mockFetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    llmBodies.push(String(init?.body ?? ''))
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  // 1. Private server (open=false): zero local sanctions and zero LLM calls
  const priv = start({
    port: 0, data: folder(), quiet: true, accountKey: passKey,
    safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', fetchImpl: mockFetch },
  })
  try {
    const p1 = await person(priv.port, 'Friend1', { account: await pass('a-f1', 'Friend1', 'localhost') })
    const w1 = await p1.next('welcome')
    const p2 = await person(priv.port, 'Friend2', { account: await pass('a-f2', 'Friend2', 'localhost') })
    await p2.next('welcome')
    const ch = w1.channels.find((c) => c.kind === 'text')!.id

    p2.send({ t: 'say', channel: ch, text: 'kys haha jk' })
    expect((await p1.next('message', (m) => m.message.text === 'kys haha jk')).message.text).toBe('kys haha jk')
    p2.send({ t: 'say', channel: ch, text: 'private chat message between friends must never hit llm' })
    await p1.next('message', (m) => m.message.text.includes('must never hit llm'))
    await new Promise((r) => setTimeout(r, 80))
    expect(priv.admin.isShadowbanned('a-f2')).toBe(false)
    expect(llmBodies.length).toBe(0)
    p1.socket.close(); p2.socket.close()
  } finally {
    await priv.stop()
  }

  // 2. Role/key-restricted channel on an OPEN hub: must NEVER send channel content to external LLM
  const hub = start({
    legacyRoomKeys: true,
    port: 0, data: folder(), quiet: true, open: true, accountKey: passKey, places: 'places.test', main: 'hub',
    safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', fetchImpl: mockFetch },
  })
  try {
    const host = 'hub.places.test'
    const owner = await person(hub.port, 'Ayk', { host, account: await pass('a-owner', 'Ayk', host) })
    await owner.next('welcome')
    owner.send({ t: 'channel', op: 'create', name: 'VIP', kind: 'text' })
    const vip = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'VIP'))).channels.find((c) => c.name === 'VIP')!
    // Lock VIP channel with a key so openToAll(vip) is false
    owner.send({ t: 'roomcfg', channel: vip.id, closed: true })
    const locked = (await owner.next('channels', (m) => Boolean(m.channels.find((c) => c.id === vip.id)?.inviteCode))).channels.find((c) => c.id === vip.id)!
    const member = await person(hub.port, 'VipGuest', { host, account: await pass('a-vip', 'VipGuest', host) })
    await member.next('welcome')
    member.send({ t: 'room_unlock', channel: vip.id, key: locked.inviteCode! })
    await member.next('channels', (m) => m.channels.some((c) => c.id === vip.id))
    member.send({ t: 'say', channel: vip.id, text: 'confidential discussion inside restricted hub channel' })
    await owner.next('message', (m) => m.message.text.includes('confidential discussion'))
    await new Promise((r) => setTimeout(r, 80))
    expect(llmBodies.length).toBe(0)
    // Positive control: the exact same newcomer in an open channel on the same hub DOES trigger LLM triage,
    // and NONE of the sent LLM payloads ever contain the confidential VIP channel text.
    owner.send({ t: 'channel', op: 'create', name: 'OpenCheck', kind: 'text' })
    const openLobby = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'OpenCheck'))).channels.find((c) => c.name === 'OpenCheck')!
    member.send({ t: 'say', channel: openLobby.id, text: 'public discussion inside open hub channel' })
    await owner.next('message', (m) => m.message.text.includes('public discussion'))
    for (let i = 0; i < 30 && llmBodies.length === 0; i++) await new Promise((r) => setTimeout(r, 20))
    expect(llmBodies.some((b) => b.includes('public discussion'))).toBe(true)
    expect(llmBodies.every((b) => !b.includes('confidential discussion'))).toBe(true)
    expect(llmBodies.every((b) => !b.includes('must never hit llm'))).toBe(true)
    owner.socket.close(); member.socket.close()
  } finally {
    await hub.stop()
  }
})

test('Auto-Guard protects guest-hidden public hub channels (#general) while skipping member-restricted role channels', async () => {
  const llmTexts: string[] = []
  const mockFetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] }
    const prompt = JSON.parse(body.messages?.[1]?.content ?? '{}') as { target?: { text?: string } }
    const txt = prompt.target?.text ?? ''
    llmTexts.push(txt)
    const verdict = txt.includes('pornhub.com')
      ? { action: 'delete', category: 'harassment', confidence: 0.92, reason: 'Lien pornographique non sollicite' }
      : { action: 'allow', category: 'harassment', confidence: 0.05, reason: 'ok' }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }), { status: 200 })
  }) as unknown as typeof fetch

  const hub = start({
    port: 0, data: folder(), quiet: true, open: true, accountKey: passKey, places: 'places.test', main: 'hub',
    safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', raidMinOffenders: 10, fetchImpl: mockFetch },
  })
  try {
    hub.admin.setAutoShield('a-owner', false)
    const host = 'hub.places.test'
    const owner = await person(hub.port, 'Ayk', { host, account: await pass('a-owner', 'Ayk', host) })
    await owner.next('welcome')
    const bystander = await person(hub.port, 'Alice', { host, account: await pass('a-alice', 'Alice', host) })
    await bystander.next('welcome')

    // 1. Exact production #general setup: access='all' with role:guest denied VIEW_CHANNEL
    owner.send({ t: 'channel', op: 'create', name: 'general', kind: 'text' })
    const gen = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'general'))).channels.find((c) => c.name === 'general')!
    owner.send({ t: 'role', op: 'override', channel: gen.id, targetKind: 'role', targetId: 'guest', allow: 0, deny: PERM.VIEW_CHANNEL })
    await owner.next('channels', (m) => Boolean(m.channels.find((c) => c.id === gen.id)?.overrides?.some((o) => o.targetId === 'guest' && (o.deny & PERM.VIEW_CHANNEL) !== 0)))

    const troll1 = await person(hub.port, '906642', { host, account: await pass('a-troll-url', '906642', host) })
    await troll1.next('welcome')
    troll1.send({ t: 'say', channel: gen.id, text: 'https://pornhub.com niggers' })
    await troll1.next('message', (m) => m.message.text.includes('pornhub.com'))
    expect(await bystander.none('message', (m) => m.message.text.includes('pornhub.com'))).toBe(true)
    expect(hub.admin.isShadowbanned('a-troll-url')).toBe(true)

    const troll2 = await person(hub.port, 'TrollMention', { host, account: await pass('a-troll-mention', 'TrollMention', host) })
    await troll2.next('welcome')
    troll2.send({ t: 'say', channel: gen.id, text: '@Ayk fuck u nigger' })
    await troll2.next('message', (m) => m.message.text.includes('fuck u'))
    expect(await bystander.none('message', (m) => m.message.text.includes('fuck u'))).toBe(true)
    expect(hub.admin.isShadowbanned('a-troll-mention')).toBe(true)

    // Bare porn URL routes to Layer 2 LLM and is deleted automatically even on a guest-hidden public channel
    const spammer = await person(hub.port, 'PornSpammer', { host, account: await pass('a-porn', 'PornSpammer', host) })
    await spammer.next('welcome')
    spammer.send({ t: 'say', channel: gen.id, text: 'https://pornhub.com' })
    const pornMsg = await bystander.next('message', (m) => m.message.text === 'https://pornhub.com')
    await bystander.next('unsaid', (m) => m.message === pornMsg.message.id)
    expect(llmTexts.some((t) => t.includes('pornhub.com'))).toBe(true)

    // 2. Role-restricted channel (role:member denied VIEW_CHANNEL, specific member allowed): Auto-Guard must NOT touch it
    owner.send({ t: 'channel', op: 'create', name: 'StaffOnly', kind: 'text' })
    const staffCh = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'StaffOnly'))).channels.find((c) => c.name === 'StaffOnly')!
    const insider = await person(hub.port, 'Insider', { host, account: await pass('a-insider', 'Insider', host) })
    const insiderW = await insider.next('welcome')
    owner.send({ t: 'role', op: 'override', channel: staffCh.id, targetKind: 'role', targetId: 'member', allow: 0, deny: PERM.VIEW_CHANNEL })
    owner.send({ t: 'role', op: 'override', channel: staffCh.id, targetKind: 'member', targetId: insiderW.me, allow: PERM.VIEW_CHANNEL | PERM.SEND_MESSAGES, deny: 0 })
    await insider.next('channels', (m) => Boolean(m.channels.find((c) => c.id === staffCh.id)?.overrides?.some((o) => o.targetId === insiderW.me)))
    const llmBefore = llmTexts.length
    insider.send({ t: 'say', channel: staffCh.id, text: 'kys private staff quote test' })
    await owner.next('message', (m) => m.message.text.includes('private staff quote test'))
    insider.send({ t: 'say', channel: staffCh.id, text: 'kys' })
    await owner.next('message', (m) => m.message.channel === staffCh.id && m.message.text === 'kys')
    await new Promise((r) => setTimeout(r, 80))
    expect(hub.admin.isShadowbanned('a-insider')).toBe(false)
    expect(llmTexts.length).toBe(llmBefore)

    for (const c of [owner, bystander, troll1, troll2, spammer, insider]) c.socket.close()
  } finally {
    await hub.stop()
  }
})

test('reconnecting clients receive bounded 24h unsaid replays for visible channels only (never private rooms or shadowbanned accounts)', async () => {
  // 1. Store-level retention bound: <= 1000 rows kept (two `/delete 100` in a row stay well inside) and entries > 24h pruned cleanly
  const store = openStore(folder(), { hub: true })
  try {
    const baseAt = 1_800_000_000_000
    for (let i = 1; i <= 1050; i++) store.recordUnsaid('gen', i, baseAt + i * 1000)
    const kept = store.recentUnsaid(baseAt - 10_000)
    expect(kept.length).toBe(1000)
    expect(kept[0]?.message).toBe(1050)
    expect(kept.at(-1)?.message).toBe(51)
    expect(store.recentUnsaid(baseAt + 1050 * 1000 + 1)).toEqual([])
  } finally {
    store.close()
  }

  // 2. Live server: message deleted while member is offline replays as `unsaid` on reconnect; private room deletion never leaks
  const hub = start({ legacyRoomKeys: true, port: 0, data: folder(), quiet: true, open: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  try {
    const host = 'hub.places.test'
    const owner = await person(hub.port, 'Ayk', { host, account: await pass('a-owner', 'Ayk', host) })
    const ownerW = await owner.next('welcome')
    const pubCh = ownerW.channels.find((c) => c.kind === 'text')!.id

    owner.send({ t: 'channel', op: 'create', name: 'Secret', kind: 'text' })
    const secret = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'Secret'))).channels.find((c) => c.name === 'Secret')!
    owner.send({ t: 'roomcfg', channel: secret.id, closed: true })
    await owner.next('channels', (m) => Boolean(m.channels.find((c) => c.id === secret.id)?.inviteCode))

    owner.send({ t: 'say', channel: pubCh, text: 'public message to purge' })
    const pubMsg = await owner.next('message', (m) => m.message.text === 'public message to purge')
    owner.send({ t: 'say', channel: secret.id, text: 'secret message to purge' })
    const secMsg = await owner.next('message', (m) => m.message.text === 'secret message to purge')

    owner.send({ t: 'unsay', message: pubMsg.message.id })
    await owner.next('unsaid', (m) => m.message === pubMsg.message.id)
    owner.send({ t: 'unsay', message: secMsg.message.id })
    await owner.next('unsaid', (m) => m.message === secMsg.message.id)

    // Regular member connects AFTER deletion: receives unsaid for public channel, NEVER for private channel
    const member = await person(hub.port, 'Alice', { host, account: await pass('a-alice', 'Alice', host) })
    await member.next('welcome')
    const replayed = await member.next('unsaid', (m) => m.channel === pubCh && m.message === pubMsg.message.id)
    expect(replayed.message).toBe(pubMsg.message.id)
    expect(await member.none('unsaid', (m) => m.channel === secret.id)).toBe(true)

    owner.socket.close(); member.socket.close()
  } finally {
    await hub.stop()
  }
})

test('Auto-Guard LLM screens public server creation, rename, and private-to-public promotion while leaving private servers unpoliced', async () => {
  const makeGate = () => {
    let done = (): void => {}
    let entered = false
    const promise = new Promise<void>((resolve) => { done = resolve })
    return {
      hold: () => { entered = true; return promise },
      waitEntered: async () => { while (!entered) await Bun.sleep(5) },
      release: () => done(),
    }
  }
  let llmCalls = 0
  const renameGate = makeGate()
  const overlapGate = makeGate()
  const cancelGate = makeGate()
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    llmCalls += 1
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] }
    const payload = JSON.parse(body.messages?.[1]?.content ?? '{}') as { listing?: { name?: string; about?: string; tags?: string[] } }
    const text = `${payload.listing?.name ?? ''} ${payload.listing?.about ?? ''} ${(payload.listing?.tags ?? []).join(' ')}`.toLowerCase()
    if (text.includes('cozy guild fr')) await renameGate.hold()
    if (text.includes('overlap test')) await overlapGate.hold()
    if (text.includes('cancel promo')) await cancelGate.hold()
    const verdict = text.includes('1488') || text.includes('codedhate')
      ? { action: 'block', category: 'hate_slur', confidence: 0.94, reason: 'Contenu haineux detecte' }
      : { action: 'allow', category: 'hate_slur', confidence: 0.05, reason: 'ok' }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }), { status: 200 })
  }) as unknown as typeof fetch

  const server = start({
    port: 0,
    data: folder(),
    quiet: true,
    open: true,
    accountKey: passKey,
    places: 'places.test',
    main: 'hub',
    safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', llmActorPerMin: 20, fetchImpl: mockFetch },
  })
  const at = (host: string, path: string, init: RequestInit = {}) =>
    fetch(`http://localhost:${server.port}${path}`, {
      ...init,
      headers: { host: `${host}:${server.port}`, ...(init.headers as Record<string, string> | undefined) },
    })

  try {
    const frontPass = await pass('a-creator', 'Creator', 'new.places.test')

    // 1. Deterministic Layer 1 blocks exclusionary server name and slur tags synchronously with zero LLM calls
    const detRes = await at('new.places.test', '/api/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${frontPass}` },
      body: JSON.stringify({ name: 'Goy Free Zone', access: 'public' }),
    })
    expect(detRes.status).toBe(400)
    expect(await detRes.json()).toEqual({ error: 'name' })
    expect(llmCalls).toBe(0)

    const tagRes = await at('new.places.test', '/api/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${frontPass}` },
      body: JSON.stringify({ name: 'Clean Club', access: 'public', tags: ['nazi'] }),
    })
    expect(tagRes.status).toBe(400)
    expect(llmCalls).toBe(0)

    // 2. Private server with coded/ambiguous name is NOT sent to LLM
    const privRes = await at('new.places.test', '/api/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${frontPass}` },
      body: JSON.stringify({ name: 'Squad 1488', access: 'private' }),
    })
    expect(privRes.status).toBe(200)
    const privMade = await privRes.json() as { address: string; admin: string }
    expect(llmCalls).toBe(0)

    // 3. Public server with coded hate name is blocked by Layer 2 LLM before creation
    const pubBadRes = await at('new.places.test', '/api/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${frontPass}` },
      body: JSON.stringify({ name: 'Squad 1488 Public', access: 'public' }),
    })
    expect(pubBadRes.status).toBe(400)
    expect(await pubBadRes.json()).toEqual({ error: 'name' })
    expect(llmCalls).toBe(1)

    // 4. Clean public server passes Layer 2 LLM and appears in directory
    const pubOkRes = await at('new.places.test', '/api/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${frontPass}` },
      body: JSON.stringify({ name: 'Cozy Guild', access: 'public', tags: ['gaming'] }),
    })
    expect(pubOkRes.status).toBe(200)
    const pubOkMade = await pubOkRes.json() as { address: string; admin: string }
    expect(llmCalls).toBe(2)

    // 5. Promoting private "Squad 1488" to public via WS is blocked by Layer 2 LLM and keeps it private
    const privHost = new URL(privMade.address).hostname
    const privAdmin = await person(server.port, 'Creator', {
      host: privHost,
      account: await pass('a-creator', 'Creator', privHost),
      admin: privMade.admin,
    })
    await privAdmin.next('welcome')
    privAdmin.send({ t: 'server', access: 'public' })
    expect((await privAdmin.next('error')).code).toBe('bad')
    expect(llmCalls).toBe(3)
    const dirAfterFlip = await (await at('new.places.test', '/api/places')).json() as { places: { name: string }[] }
    expect(dirAfterFlip.places.some((p) => p.name.includes('1488'))).toBe(false)

    // 6. Renaming a public server to a coded hate name via WS is blocked; unrelated AFK update skips LLM
    const pubHost = new URL(pubOkMade.address).hostname
    const pubAdmin = await person(server.port, 'Creator', {
      host: pubHost,
      account: await pass('a-creator', 'Creator', pubHost),
      admin: pubOkMade.admin,
    })
    await pubAdmin.next('welcome')
    pubAdmin.send({ t: 'server', name: 'CodedHate Club' })
    expect((await pubAdmin.next('error')).code).toBe('bad')
    expect(llmCalls).toBe(4)

    pubAdmin.send({ t: 'server', afkTimeoutSecs: 300 })
    const afkInfo = await pubAdmin.next('info')
    expect(afkInfo.info.name).toBe('Cozy Guild')
    expect(afkInfo.info.afkTimeoutSecs).toBe(300)
    expect(llmCalls).toBe(4)

    // 7. Renaming a public server to a clean name succeeds even if a concurrent disjoint AFK update commits mid-review
    pubAdmin.send({ t: 'server', name: 'Cozy Guild FR', about: 'Chill coop sessions' })
    await renameGate.waitEntered()
    pubAdmin.send({ t: 'server', afkTimeoutSecs: 900 })
    const afkConcurrent = await pubAdmin.next('info', (m) => m.info.afkTimeoutSecs === 900)
    expect(afkConcurrent.info.name).toBe('Cozy Guild')
    renameGate.release()
    const renamed = await pubAdmin.next('info', (m) => m.info.name === 'Cozy Guild FR')
    expect(renamed.info.about).toBe('Chill coop sessions')
    expect(renamed.info.afkTimeoutSecs).toBe(900)
    expect(llmCalls).toBe(5)

    // 8. Overlapping concurrent AFK write invalidates deferred { name, afkTimeoutSecs } so newer AFK value is never overwritten
    pubAdmin.send({ t: 'server', name: 'Overlap Test', afkTimeoutSecs: 300 })
    await overlapGate.waitEntered()
    pubAdmin.send({ t: 'server', afkTimeoutSecs: 1800 })
    const afk1800 = await pubAdmin.next('info', (m) => m.info.afkTimeoutSecs === 1800)
    expect(afk1800.info.afkTimeoutSecs).toBe(1800)
    overlapGate.release()
    expect((await pubAdmin.next('error')).code).toBe('bad')
    expect((await (await at(pubHost, '/api/info')).json() as { name: string; afkTimeoutSecs: number })).toMatchObject({
      name: 'Cozy Guild FR',
      afkTimeoutSecs: 1800,
    })

    // 9. Cancelled promotion (access: 'public' followed by access: 'private' mid-review) never publishes the server
    const cancelPrivRes = await at('new.places.test', '/api/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${frontPass}` },
      body: JSON.stringify({ name: 'Cancel Promo', access: 'private' }),
    })
    expect(cancelPrivRes.status).toBe(200)
    const cancelMade = await cancelPrivRes.json() as { address: string; admin: string }
    const cancelHost = new URL(cancelMade.address).hostname
    const cancelAdmin = await person(server.port, 'Creator', {
      host: cancelHost,
      account: await pass('a-creator', 'Creator', cancelHost),
      admin: cancelMade.admin,
    })
    await cancelAdmin.next('welcome')
    cancelAdmin.send({ t: 'server', access: 'public' })
    await cancelGate.waitEntered()
    cancelAdmin.send({ t: 'server', access: 'private' })
    await cancelAdmin.next('info')
    cancelGate.release()
    expect((await cancelAdmin.next('error')).code).toBe('bad')
    const dirAfterCancel = await (await at('new.places.test', '/api/places')).json() as { places: { name: string }[] }
    expect(dirAfterCancel.places.some((p) => p.name === 'Cancel Promo')).toBe(false)

    // 10. Quota exhaustion on repeated blocked public server creates returns 429 slow (never bypasses into creation)
    const spamServer = start({
      port: 0,
      data: folder(),
      quiet: true,
      open: true,
      accountKey: passKey,
      places: 'places.test',
      main: 'hub',
      safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', llmActorPerMin: 1, fetchImpl: mockFetch },
    })
    try {
      const spamPass = await pass('a-spammer', 'Spammer', 'new.places.test')
      const req = () => fetch(`http://localhost:${spamServer.port}/api/places`, {
        method: 'POST',
        headers: { host: `new.places.test:${spamServer.port}`, 'content-type': 'application/json', authorization: `Bearer ${spamPass}` },
        body: JSON.stringify({ name: 'Squad 1488 Spam', access: 'public' }),
      })
      expect((await req()).status).toBe(400)
      const second = await req()
      expect(second.status).toBe(429)
      expect(await second.json()).toEqual({ error: 'slow' })
    } finally {
      await spamServer.stop()
    }

    privAdmin.socket.close()
    pubAdmin.socket.close()
    cancelAdmin.socket.close()
  } finally {
    await server.stop()
  }
})
