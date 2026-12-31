// The agent API: reading, drafting and sending with strict scopes, server text channels, and servers an agent makes.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { channelMlsScope } from '../../../shared/e2ee'
import { start } from '../../host/start'
import { accountKey, b64, device, folder, folders, friends, FRONT, hosting, keys, nap, pass, placeSocket } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('agent HTTP API: read/unread/thread/search/draft/send/read with strict scopes, live drafts, WS block, and instant revocation', async () => {
  const sentPushes: { title: string; body: string }[] = []
  const push = { send: async (_d: unknown, words: { title: string; body: string }) => { sentPushes.push(words); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'tok-agent', platform: 'ios', key: Buffer.alloc(32, 9).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })

  const agentPass = async (sub: string, name: string, sid: string, scopes: string[]) => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, sid, agent: true, scopes, exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const call = (path: string, jwt: string, body?: unknown) =>
    fetch(`http://localhost:${server.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { host: FRONT, authorization: `Bearer ${jwt}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })

  // Mat writes to Ada -> unread on Ada's side
  mat.send({ t: 'say', to: 'ada-id', text: 'Le mot de passe dans le vault est casse' })
  await ada.next('note')

  const sidRead = '1111111111111111'
  const sidDraft = '2222222222222222'
  const sidFull = '3333333333333333'
  const jwtRead = await agentPass('ada-id', 'Ada', sidRead, ['read'])
  const jwtDraft = await agentPass('ada-id', 'Ada', sidDraft, ['read', 'draft'])
  const jwtFull = await agentPass('ada-id', 'Ada', sidFull, ['read', 'draft', 'send'])

  // Agent JWT is refused on interactive WebSocket and /api/forget
  const ws = await device(server.port, null)
  ws.send({ t: 'hello', pass: jwtFull })
  expect((await ws.next('refused')).t).toBe('refused')
  ws.close()
  const forgetRes = await fetch(`http://localhost:${server.port}/api/forget`, { method: 'POST', headers: { host: FRONT }, body: jwtFull })
  expect(forgetRes.status).toBe(403)

  // GET /api/agent/me, /unread, /thread, /search
  const me = (await (await call('/api/agent/me', jwtRead)).json()) as { name: string; unreadTotal: number; friends: { name: string; unread: number }[] }
  expect(me.name).toBe('Ada')
  expect(me.unreadTotal).toBe(1)
  expect(me.friends[0]).toMatchObject({ name: 'Mat', unread: 1 })

  const unreadRes = (await (await call('/api/agent/unread', jwtRead)).json()) as { unreadTotal: number; conversations: { name: string; notes: { authorName: string; text: string }[] }[] }
  expect(unreadRes.unreadTotal).toBe(1)
  expect(unreadRes.conversations[0]?.notes[0]).toMatchObject({ authorName: 'Mat', text: 'Le mot de passe dans le vault est casse' })

  const threadRes = (await (await call('/api/agent/thread?with=mat', jwtRead)).json()) as { name: string; notes: { text: string }[] }
  expect(threadRes.name).toBe('Mat')
  expect(threadRes.notes.length).toBe(1)

  const searchRes = (await (await call('/api/agent/search?q=vault', jwtRead)).json()) as { hits: { chatName: string; text: string }[] }
  expect(searchRes.hits[0]).toMatchObject({ chatName: 'Mat', text: 'Le mot de passe dans le vault est casse' })

  // Read-only agent cannot draft or send
  expect((await call('/api/agent/draft', jwtRead, { to: 'Mat', text: 'nope' })).status).toBe(403)
  expect((await call('/api/agent/send', jwtRead, { to: 'Mat', text: 'nope' })).status).toBe(403)

  // Draft agent pushes live draft to Ada's open Rooftop window and persists it for reconnect
  const draftRes = await call('/api/agent/draft', jwtDraft, { to: 'Mat', text: 'C est bon, reessaie maintenant' })
  expect(draftRes.status).toBe(200)
  const liveDraft = await ada.next('draft')
  expect(liveDraft).toMatchObject({ t: 'draft', with: 'mat-id', text: 'C est bon, reessaie maintenant' })
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  const w2 = await ada2.next('welcome')
  expect(w2.drafts?.[0]).toMatchObject({ with: 'mat-id', text: 'C est bon, reessaie maintenant' })
  ada2.close()
  expect((await call('/api/agent/send', jwtDraft, { to: 'Mat', text: 'blocked' })).status).toBe(403)

  // Full agent sends message -> reaches Mat live + triggers push + clears Ada's pending draft
  const sendRes = await call('/api/agent/send', jwtFull, { to: 'Mat', text: 'C est corrige dans le coffre' })
  expect(sendRes.status).toBe(200)
  const gotByMat = await mat.next('note', (m) => m.note.text === 'C est corrige dans le coffre')
  expect(gotByMat.note.from).toBe('ada-id')
  const clearedDraft = await ada.next('draft', (m) => m.with === 'mat-id' && m.text === '')
  expect(clearedDraft.text).toBe('')
  await nap(60)
  expect(sentPushes.at(-1)?.body).toBe('C est corrige dans le coffre')

  // Instant revocation via kick_device blocks the still-unexpired JWT immediately
  ada.send({ t: 'kick_device', id: sidFull })
  await nap(40)
  expect((await call('/api/agent/me', jwtFull)).status).toBe(401)
  expect((await call('/api/agent/me', jwtRead)).status).toBe(200)

  ada.close(); mat.close()
  await server.stop()
})

test('AI agent API supports server text channels: list, unread, thread, search, read, draft, send, and strict permissions', async () => {
  const data = folder()
  const server = hosting(data, { legacyRoomKeys: true })
  const makeSpace = async (name: string, account: string, display: string) => {
    const r = await fetch(`http://localhost:${server.port}/api/places`, {
      method: 'POST',
      headers: { host: FRONT, 'content-type': 'application/json', authorization: `Bearer ${await pass(account, display)}` },
      body: JSON.stringify({ name, access: 'public' }),
    })
    expect(r.status).toBe(200)
    const body = (await r.json()) as { address: string }
    const placeHost = new URL(body.address).host
    return { placeHost, slug: placeHost.split('.')[0]! }
  }

  const guild = await makeSpace('Guild', 'ada-id', 'Ada')
  const other = await makeSpace('Other', 'ada-id', 'Ada')

  // Ada (owner) and Mat (regular member) join Guild; Ada also joins Other.
  const adaPlace = await placeSocket(server.port, guild.placeHost, 'ada-id', 'Ada')
  expect(adaPlace.welcome.t).toBe('welcome')

  // Create channels on Guild: #idées (accented), #updates, #deploys (readonly), #secret (closed private).
  // Note: Guild and Other already have a default #general channel.
  adaPlace.send({ t: 'channel', op: 'create', name: 'idées', kind: 'text' })
  await adaPlace.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'idées'))
  adaPlace.send({ t: 'channel', op: 'create', name: 'updates', kind: 'text' })
  await adaPlace.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'updates'))
  adaPlace.send({ t: 'channel', op: 'create', name: 'deploys', kind: 'text', readonly: true })
  await adaPlace.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'deploys'))
  adaPlace.send({ t: 'channel', op: 'create', name: 'secret', kind: 'text', closed: true })
  const chEvt = await adaPlace.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'secret'))
  const channels = chEvt.channels as Array<{ id: string; name: string; kind: string }>
  const ideesCh = channels.find((c) => c.name === 'idées')!
  const updatesCh = channels.find((c) => c.name === 'updates')!
  const deploysCh = channels.find((c) => c.name === 'deploys')!
  const secretCh = channels.find((c) => c.name === 'secret')!
  expect(ideesCh && updatesCh && deploysCh && secretCh).toBeTruthy()

  // Ada joins Other (both Guild and Other have a default #general channel, making "#general" ambiguous across servers).
  const otherPlace = await placeSocket(server.port, other.placeHost, 'ada-id', 'Ada')

  // Mat joins Guild (as a regular member: cannot see #secret, cannot write in #deploys).
  const matPlace = await placeSocket(server.port, guild.placeHost, 'mat-id', 'Mat')

  // Connect home desk for Ada and Mat so spaces & live drafts sync cleanly.
  const [adaHome, matHome] = await friends(server.port)
  await nap(40)

  // Mat writes in #updates -> unread for Ada.
  matPlace.send({ t: 'say', channel: updatesCh.id, text: 'On migre les depots GitHub ce soir' })
  const gotByAda = await adaPlace.next('message', (m) => (m.message as { channel: string }).channel === updatesCh.id)
  const matMsgId = (gotByAda.message as { id: number }).id

  // Ada writes in #secret -> Mat MUST NEVER see it in /me, /thread, /search, /unread, or cross-channel reply.
  adaPlace.send({ t: 'say', channel: secretCh.id, text: 'Secret launch keyword xyzzy99' })
  const secretEvt = await adaPlace.next('message', (m) => (m.message as { channel: string }).channel === secretCh.id)
  const secretMsgId = (secretEvt.message as { id: number }).id

  const agentPass = async (sub: string, name: string, sid: string, scopes: string[]) => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, sid, agent: true, scopes, exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const call = (path: string, jwt: string, body?: unknown) =>
    fetch(`http://localhost:${server.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { host: FRONT, authorization: `Bearer ${jwt}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })

  const adaRead = await agentPass('ada-id', 'Ada', 'a111111111111111', ['read'])
  const adaDraft = await agentPass('ada-id', 'Ada', 'a222222222222222', ['read', 'draft'])
  const adaFull = await agentPass('ada-id', 'Ada', 'a333333333333333', ['read', 'draft', 'send'])
  const matFull = await agentPass('mat-id', 'Mat', 'm333333333333333', ['read', 'draft', 'send'])
  const strangerFull = await agentPass('stranger-id', 'Stranger', 's333333333333333', ['read', 'draft', 'send'])

  const updatesKey = `c:${guild.slug}:${updatesCh.id}`
  const ideesKey = `c:${guild.slug}:${ideesCh.id}`
  const secretKey = `c:${guild.slug}:${secretCh.id}`

  // 1) GET /api/agent/me lists servers & channels with permissions & unread counts.
  const meAda = (await (await call('/api/agent/me', adaRead)).json()) as {
    servers: Array<{ slug: string; name: string; channels: Array<{ id: string; name: string; unread: number; canWrite: boolean }> }>
    serverUnreadTotal: number
  }
  const guildAda = meAda.servers.find((s) => s.slug === guild.slug)!
  expect(guildAda.name).toBe('Guild')
  expect(guildAda.channels.find((c) => c.name === 'updates')).toMatchObject({ id: updatesKey, unread: 1, canWrite: true })
  expect(guildAda.channels.find((c) => c.name === 'secret')).toBeTruthy()
  expect(meAda.serverUnreadTotal).toBeGreaterThanOrEqual(1)

  const meMat = (await (await call('/api/agent/me', matFull)).json()) as typeof meAda
  const guildMat = meMat.servers.find((s) => s.slug === guild.slug)!
  expect(guildMat.channels.find((c) => c.name === 'secret')).toBeUndefined()
  expect(guildMat.channels.find((c) => c.name === 'deploys')).toMatchObject({ canWrite: false })

  // 2) GET /api/agent/unread includes Guild / #updates for Ada.
  const unreadAda = (await (await call('/api/agent/unread', adaRead)).json()) as {
    conversations: Array<{ with: string; kind: string; name: string; unread: number; notes: Array<{ authorName: string; text: string }> }>
  }
  const updatesUnread = unreadAda.conversations.find((c) => c.with === updatesKey)
  expect(updatesUnread).toMatchObject({ kind: 'channel', name: 'Guild / #updates', unread: 1 })
  expect(updatesUnread?.notes[0]).toMatchObject({ authorName: 'Mat', text: 'On migre les depots GitHub ce soir' })

  // 3) Target resolution: Server/#channel, #channel, accent-folding, ambiguity (409), canonical ID, and strict non-member/private isolation.
  expect((await call('/api/agent/thread?with=' + encodeURIComponent('Guild/#updates'), adaRead)).status).toBe(200)
  expect((await call('/api/agent/thread?with=' + encodeURIComponent('#updates'), adaRead)).status).toBe(200)
  const foldedIdees = await call('/api/agent/thread?with=' + encodeURIComponent('Guild/#idees'), adaRead)
  expect(foldedIdees.status).toBe(200)
  expect(((await foldedIdees.json()) as { with: string }).with).toBe(ideesKey)
  const ambig = await call('/api/agent/thread?with=' + encodeURIComponent('#general'), adaRead)
  expect(ambig.status).toBe(409)
  expect(((await ambig.json()) as { matches: unknown[] }).matches.length).toBe(2)

  // Private channel & non-member strictly blocked (404, zero existence leak).
  expect((await call(`/api/agent/thread?with=${encodeURIComponent(secretKey)}`, matFull)).status).toBe(404)
  expect((await call(`/api/agent/thread?with=${encodeURIComponent(updatesKey)}`, strangerFull)).status).toBe(404)

  // 4) Search finds server channel messages for Ada, and NEVER leaks #secret to Mat.
  const searchAda = (await (await call('/api/agent/search?q=depots', adaRead)).json()) as { hits: Array<{ kind: string; chatName: string; text: string }> }
  expect(searchAda.hits[0]).toMatchObject({ kind: 'channel', chatName: 'Guild / #updates', text: 'On migre les depots GitHub ce soir' })
  // A server is in one's rail and among those one is a member of: read once all the same.
  expect(searchAda.hits.filter((h) => h.text === 'On migre les depots GitHub ce soir').length).toBe(1)
  expect(meAda.servers.filter((s) => s.slug === guild.slug).length).toBe(1)
  const searchSecretMat = (await (await call('/api/agent/search?q=xyzzy99', matFull)).json()) as { hits: unknown[] }
  expect(searchSecretMat.hits).toEqual([])

  // 5) Scope & readonly guards on draft and send.
  expect((await call('/api/agent/draft', adaRead, { to: 'Guild/#updates', text: 'nope' })).status).toBe(403)
  expect((await call('/api/agent/send', adaDraft, { to: 'Guild/#updates', text: 'nope' })).status).toBe(403)
  expect((await call('/api/agent/draft', matFull, { to: 'Guild/#deploys', text: 'cannot write here' })).status).toBe(403)
  expect((await call('/api/agent/send', matFull, { to: 'Guild/#deploys', text: 'cannot write here' })).status).toBe(403)
  expect((await call('/api/agent/send', matFull, { to: secretKey, text: 'no access' })).status).toBe(404)
  // Overlong message rejected instead of silently truncated; cross-channel reply id ignored (never leaks #secret).
  expect((await call('/api/agent/send', adaFull, { to: 'Guild/#updates', text: 'x'.repeat(4001) })).status).toBe(400)
  const crossReply = await call('/api/agent/send', matFull, { to: 'Guild/#updates', text: 'probe', reply: secretMsgId })
  expect(crossReply.status).toBe(200)
  expect(((await crossReply.json()) as { note: { reply?: unknown } }).note.reply).toBeUndefined()
  await adaPlace.next('message', (m) => (m.message as { text: string }).text === 'probe')

  // 6) Draft persists and pushes live WS event to Ada; send posts live into #updates, notifies Mat over WS, and clears draft.
  const draftRes = await call('/api/agent/draft', adaDraft, { to: 'Guild/#updates', text: 'Brouillon pour #updates', reply: matMsgId })
  expect(draftRes.status).toBe(200)
  const liveDraft = await adaHome.next('draft', (m) => m.with === updatesKey)
  expect(liveDraft).toMatchObject({ t: 'draft', with: updatesKey, text: 'Brouillon pour #updates', reply: matMsgId })

  const sendRes = await call('/api/agent/send', adaFull, { to: 'Guild/#updates', text: 'Les equipes sont retirees sur guild.example', reply: matMsgId })
  expect(sendRes.status).toBe(200)
  const sendBody = (await sendRes.json()) as { ok: boolean; kind: string; with: string; note: { id: number; authorName: string; text: string; reply?: { id: number } } }
  expect(sendBody).toMatchObject({
    ok: true,
    kind: 'channel',
    with: updatesKey,
    note: { authorName: 'Ada', text: 'Les equipes sont retirees sur guild.example', reply: { id: matMsgId } },
  })
  // Mat receives the real-time WebSocket message inside Guild/#updates!
  const matLiveMsg = await matPlace.next('message', (m) => (m.message as { text: string }).text === 'Les equipes sont retirees sur guild.example')
  expect((matLiveMsg.message as { channel: string }).channel).toBe(updatesCh.id)
  // Plain default profile sends without persona bloat.
  expect((matLiveMsg.message as { persona?: unknown }).persona).toBeUndefined()
  // Ada's draft was cleared automatically.
  const cleared = await adaHome.next('draft', (m) => m.with === updatesKey && m.text === '')
  expect(cleared.text).toBe('')

  // 6b) When the account has a saved chat formatting style, agent /send preserves it in both server channels and DMs.
  adaHome.send({
    t: 'profile_save',
    profile: {
      name: 'Ada',
      color: '#10B981',
      style: { font: 'terminal', mode: 'gradient', color2: '#38BDF8', bold: true, frame: 'slash' },
    },
  })
  await adaHome.next('profiles', (m) => (m.profiles as Array<{ style?: { font?: string } }>)[0]?.style?.font === 'terminal')

  const styledChannelRes = await call('/api/agent/send', adaFull, { to: 'Guild/#updates', text: 'Message stylé salon' })
  expect(styledChannelRes.status).toBe(200)
  const matStyledChannelMsg = await matPlace.next('message', (m) => (m.message as { text: string }).text === 'Message stylé salon')
  expect((matStyledChannelMsg.message as { persona?: unknown }).persona).toMatchObject({
    name: 'Ada',
    handle: 'Ada',
    color: '#10B981',
    style: { font: 'terminal', mode: 'gradient', color2: '#38BDF8', bold: true, frame: 'slash' },
  })

  const styledDmRes = await call('/api/agent/send', adaFull, { to: 'Mat', text: 'Message stylé MP' })
  expect(styledDmRes.status).toBe(200)
  const styledDmBody = (await styledDmRes.json()) as { note: { persona?: unknown } }
  expect(styledDmBody.note.persona).toMatchObject({
    name: 'Ada',
    handle: 'Ada',
    color: '#10B981',
    style: { font: 'terminal', mode: 'gradient', color2: '#38BDF8', bold: true, frame: 'slash' },
  })

  // 7) POST /api/agent/read clears unread count for Mat on Guild/#updates.
  const readRes = await call('/api/agent/read', matFull, { with: 'Guild/#updates' })
  expect(readRes.status).toBe(200)
  const matThreadAfter = (await (await call('/api/agent/thread?with=' + encodeURIComponent('Guild/#updates'), matFull)).json()) as { unread: number; notes: Array<{ text: string }> }
  expect(matThreadAfter.unread).toBe(0)
  expect(matThreadAfter.notes.some((n) => n.text === 'Les equipes sont retirees sur guild.example')).toBe(true)

  // 8) Regression: bare names stay DM/group-only (never misroute a private DM to a server channel or break on #general);
  // groups containing "/", ":", or "#" stay reachable by exact AND partial names; server names containing ":" work cleanly.
  adaPlace.send({ t: 'channel', op: 'create', name: 'ma', kind: 'text' })
  await adaPlace.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'ma'))
  // Bare "ma" resolves to DM "Mat", NEVER to Guild/#ma!
  const bareDm = await call('/api/agent/thread?with=ma', adaRead)
  expect(bareDm.status).toBe(200)
  expect(((await bareDm.json()) as { kind: string; with: string })).toMatchObject({ kind: 'dm', with: 'mat-id' })
  // Bare "updates" without "#" does NOT match the server channel; explicit "#updates" does.
  expect((await call('/api/agent/thread?with=updates', adaRead)).status).toBe(404)

  // Server whose display name contains ":" ("Guild: FR") resolves via full label and via "Guild: FR/#general".
  const colonSrv = await makeSpace('Guild: FR', 'ada-id', 'Ada')
  const colonPlace = await placeSocket(server.port, colonSrv.placeHost, 'ada-id', 'Ada')
  expect((await call('/api/agent/thread?with=' + encodeURIComponent('Guild: FR / #general'), adaRead)).status).toBe(200)
  expect((await call('/api/agent/thread?with=' + encodeURIComponent('Guild: FR/#general'), adaRead)).status).toBe(200)
  expect((await call('/api/agent/thread?with=' + encodeURIComponent('Guild: FR/general'), adaRead)).status).toBe(200)

  const bobHome = await device(server.port, 'bob-id', 'Bob')
  await bobHome.next('welcome')
  adaHome.send({ t: 'add', name: 'Bob' })
  await bobHome.next('person', (m) => m.as === 'ask' && m.person.id === 'ada-id')
  bobHome.send({ t: 'accept', id: 'ada-id' })
  await adaHome.next('person', (m) => m.as === 'friend' && m.person.id === 'bob-id')
  adaHome.send({ t: 'group', with: 'mat-id', add: ['bob-id'] })
  const grp1 = (await adaHome.next('group')).group
  adaHome.send({ t: 'namegroup', group: grp1.id, name: 'Dev/Ops' })
  await adaHome.next('group', (m) => m.group.id === grp1.id && m.group.name === 'Dev/Ops')
  const devOpsThread = await call('/api/agent/thread?with=' + encodeURIComponent('Dev/Ops'), adaRead)
  expect(devOpsThread.status).toBe(200)
  expect(((await devOpsThread.json()) as { kind: string; with: string }).kind).toBe('group')
  // Partial match on group containing "/" still reaches the group instead of 404.
  const devOpPartial = await call('/api/agent/thread?with=' + encodeURIComponent('Dev/Op'), adaRead)
  expect(devOpPartial.status).toBe(200)
  expect(((await devOpPartial.json()) as { kind: string; with: string }).kind).toBe('group')

  // Partial match on group containing ":" ("Projet: Alpha" -> "Projet: Al") still reaches the group.
  adaHome.send({ t: 'namegroup', group: grp1.id, name: 'Projet: Alpha' })
  await adaHome.next('group', (m) => m.group.id === grp1.id && m.group.name === 'Projet: Alpha')
  const projPartial = await call('/api/agent/thread?with=' + encodeURIComponent('Projet: Al'), adaRead)
  expect(projPartial.status).toBe(200)
  expect(((await projPartial.json()) as { kind: string }).kind).toBe('group')

  // Group named "#updates" collides with Guild/#updates -> must return 409 ambiguous instead of silently sending to channel.
  adaHome.send({ t: 'namegroup', group: grp1.id, name: '#updates' })
  await adaHome.next('group', (m) => m.group.id === grp1.id && m.group.name === '#updates')
  expect((await call('/api/agent/thread?with=' + encodeURIComponent('#updates'), adaRead)).status).toBe(409)

  // 9) Regression: clearing a saved channel draft succeeds even after the channel becomes readonly or is deleted.
  const tempDraftRes = await call('/api/agent/draft', matFull, { to: updatesKey, text: 'Draft avant readonly' })
  expect(tempDraftRes.status).toBe(200)
  adaPlace.send({ t: 'roomcfg', channel: updatesCh.id, readonly: true })
  await matPlace.next('channels', (m) => (m.channels as Array<{ id: string; readonly?: boolean }>).some((c) => c.id === updatesCh.id && c.readonly === true))
  // Mat can no longer write a new draft, but CAN clear the existing draft!
  expect((await call('/api/agent/draft', matFull, { to: updatesKey, text: 'blocked now' })).status).toBe(403)
  expect((await call('/api/agent/draft', matFull, { to: updatesKey, text: '' })).status).toBe(200)

  // Save a draft as Ada, then delete the channel -> Ada can still clear the orphaned draft by canonical id.
  expect((await call('/api/agent/draft', adaDraft, { to: ideesKey, text: 'Draft avant suppression' })).status).toBe(200)
  adaPlace.send({ t: 'channel', op: 'delete', id: ideesCh.id })
  await adaPlace.next('channels', (m) => !(m.channels as Array<{ id: string }>).some((c) => c.id === ideesCh.id))
  expect((await call('/api/agent/draft', adaDraft, { to: ideesKey, text: '' })).status).toBe(200)
  const meAfterClear = (await (await call('/api/agent/me', adaRead)).json()) as { drafts: Array<{ with: string }> }
  expect(meAfterClear.drafts.find((d) => d.with === ideesKey)).toBeUndefined()

  colonPlace.close(); bobHome.close(); adaPlace.close(); otherPlace.close(); matPlace.close(); adaHome.close(); matHome.close()
  await server.stop()
}, 20_000)

test('AI agent server creation & management: scope gating, declarative setup, live broadcasts, RBAC, hub protection, and no server delete', async () => {
  const server = hosting(folder(), { main: 'hub' })
  const DOMAIN = 'places.test'
  const adaHome = await device(server.port, 'ada-id', 'Ada')
  await adaHome.next('welcome')
  const matHome = await device(server.port, 'mat-id', 'Mat')
  await matHome.next('welcome')

  const agentPass = async (sub: string, name: string, sid: string, scopes: string[]) => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, sid, agent: true, scopes, exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const req = (method: string, path: string, jwt: string, body?: unknown) =>
    fetch(`http://localhost:${server.port}${path}`, {
      method,
      headers: { host: FRONT, authorization: `Bearer ${jwt}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })

  const adaSendOnly = await agentPass('ada-id', 'Ada', 'a100000000000001', ['read', 'draft', 'send'])
  const adaServers = await agentPass('ada-id', 'Ada', 'a100000000000002', ['read', 'draft', 'send', 'servers'])
  const matServers = await agentPass('mat-id', 'Mat', 'm100000000000001', ['read', 'servers'])

  // 1) Scope enforcement: agent without `servers` scope cannot create servers
  const deniedCreate = await req('POST', '/api/agent/servers', adaSendOnly, { name: 'Blocked Server' })
  expect(deniedCreate.status).toBe(403)
  expect(await deniedCreate.json()).toMatchObject({ error: 'scope_required', scope: 'servers' })

  // 2) Pre-validation & fail-closed access checks block invalid payloads BEFORE allocating a space folder
  const badSite = await req('POST', '/api/agent/servers', adaServers, { name: 'Bad Site', site: 'javascript:alert(1)' })
  expect(badSite.status).toBe(400)
  expect(await badSite.json()).toMatchObject({ error: 'bad_site' })
  const badPerms = await req('POST', '/api/agent/servers', adaServers, { name: 'Bad Perms', roles: [{ name: 'Mod', permissions: ['fly_to_moon'] }] })
  expect(badPerms.status).toBe(400)
  expect(await badPerms.json()).toMatchObject({ error: 'bad_permissions' })
  const badAccessPost = await req('POST', '/api/agent/servers', adaServers, { name: 'Typo Access', access: 'invite-only' })
  expect(badAccessPost.status).toBe(400)
  expect(await badAccessPost.json()).toMatchObject({ error: 'bad_access' })
  // Duplicate channel name in declarative setup fails atomically and leaves ZERO orphan server
  const dupSetup = await req('POST', '/api/agent/servers', adaServers, {
    name: 'Dup Channels',
    replaceDefault: true,
    channels: [{ name: 'news', kind: 'text' }, { name: 'NEWS', kind: 'text' }],
  })
  expect(dupSetup.status).toBe(400)
  expect(await dupSetup.json()).toMatchObject({ error: 'name_taken' })
  // Collision with seeded channel when replaceDefault is false fails cleanly and rolls back the new space
  const collideSeed = await req('POST', '/api/agent/servers', adaServers, {
    name: 'Collide Seed',
    lang: 'en',
    channels: [{ name: 'general', kind: 'text' }],
  })
  expect(collideSeed.status).toBe(409)
  expect(await collideSeed.json()).toMatchObject({ error: 'name_taken' })
  // Oversized body (> 64 KB) is rejected with 413 payload_too_large
  const hugeBody = await fetch(`http://localhost:${server.port}/api/agent/servers`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Huge', about: 'x'.repeat(70_000) }),
  })
  expect(hugeBody.status).toBe(413)
  expect(await hugeBody.json()).toMatchObject({ error: 'payload_too_large' })
  const listBefore = (await (await req('GET', '/api/agent/servers', adaSendOnly)).json()) as { servers: Array<{ slug: string }> }
  expect(listBefore.servers.filter((s) => s.slug !== 'hub')).toEqual([])

  // 2b) Omitting `access` on POST defaults fail-closed to 'private' (never public by accident)
  const defPrivRes = await req('POST', '/api/agent/servers', adaServers, { name: 'Default Private' })
  expect(defPrivRes.status).toBe(201)
  const defPriv = ((await defPrivRes.json()) as { server: { slug: string; access: string; inviteUrl: string | null } }).server
  expect(defPriv.access).toBe('private')
  expect(defPriv.inviteUrl).toContain('/i/default-private#')
  // A read-only agent (without `servers` scope) MUST NOT receive the secret private invite key!
  const readOnlyDetail = (await (await req('GET', `/api/agent/servers/${defPriv.slug}`, adaSendOnly)).json()) as { server: { inviteUrl: string | null } }
  expect(readOnlyDetail.server.inviteUrl).toBeNull()

  // 3) One-shot declarative server creation with categories, text/voice channels, AFK, roles, rules, and live rail sync
  const createdRes = await req('POST', '/api/agent/servers', adaServers, {
    name: 'Night Owls',
    access: 'private',
    about: 'Late night gaming & chill',
    tags: ['gaming', 'chill'],
    site: 'https://nightowls.example',
    rules: ['Be respectful', 'No spam'],
    lang: 'en',
    replaceDefault: true,
    categories: [
      {
        name: 'Welcome',
        channels: [
          { name: 'rules', kind: 'text', topic: 'Read first', readonly: true },
          { name: 'announcements', kind: 'text', readonly: true },
        ],
      },
      {
        name: 'Gaming',
        channels: [
          { name: 'general', kind: 'text', topic: 'Main chat' },
          { name: 'Squad 1', kind: 'voice' },
          { name: 'AFK', kind: 'voice', afk: true },
        ],
      },
    ],
    roles: [
      { name: 'Moderator', color: '#5865F2', badge: 'MOD', hoist: true, permissions: ['manage_channels', 'moderate_voice', 'timeout_ban', 'manage_messages'] },
      { name: 'VIP', color: '#F59E0B', hoist: true },
    ],
  })
  expect(createdRes.status).toBe(201)
  const created = (await createdRes.json()) as {
    ok: boolean
    server: {
      slug: string
      name: string
      access: string
      about: string
      site: string
      tags: string[]
      rules: string[]
      afkChannelId: string | null
      inviteUrl: string | null
      isOwner: boolean
      canManage: boolean
      categories: Array<{ id: string; name: string }>
      channels: Array<{ id: string; name: string; kind: string; categoryId: string | null; readonly: boolean; topic: string }>
      roles: Array<{ id: string; name: string; color: string; permissions: string[]; isSystem: boolean }>
    }
  }
  expect(created.ok).toBe(true)
  const srv = created.server
  expect(srv.slug).toBe('night-owls')
  expect(srv.name).toBe('Night Owls')
  expect(srv.access).toBe('private')
  expect(srv.about).toBe('Late night gaming & chill')
  expect(srv.site).toBe('https://nightowls.example/')
  expect(srv.rules).toEqual(['Be respectful', 'No spam'])
  expect(srv.tags).toEqual(['gaming', 'chill'])
  expect(srv.isOwner).toBe(true)
  expect(srv.canManage).toBe(true)
  expect(srv.inviteUrl).toMatch(/^https:\/\/places\.test\/i\/night-owls#[A-Za-z0-9_-]+$/)
  expect(srv.categories.map((c) => c.name)).toEqual(['Welcome', 'Gaming'])
  const rulesCh = srv.channels.find((c) => c.kind === 'text' && c.name === 'rules')!
  const generalCh = srv.channels.find((c) => c.kind === 'text' && c.name === 'general')!
  const squadCh = srv.channels.find((c) => c.kind === 'voice' && c.name === 'Squad 1')!
  const afkCh = srv.channels.find((c) => c.kind === 'voice' && c.name === 'AFK')!
  expect(rulesCh.readonly).toBe(true)
  expect(rulesCh.topic).toBe('Read first')
  expect(generalCh.categoryId).toBe(srv.categories[1]!.id)
  expect(squadCh.kind).toBe('voice')
  expect(srv.afkChannelId).toBe(afkCh.id)
  const modRole = srv.roles.find((r) => r.name === 'Moderator')!
  expect(modRole.color).toBe('#5865F2')
  expect(modRole.permissions).toEqual(expect.arrayContaining(['manage_channels', 'moderate_voice', 'timeout_ban', 'manage_messages']))
  expect(srv.roles.find((r) => r.name === 'VIP')).toBeTruthy()

  // Live rail sync: Ada's open home WebSocket receives the new server immediately
  const railUpdate = await adaHome.next('spaces', (m) => m.list.some((s) => s.slug === srv.slug))
  expect(railUpdate.list.some((s) => s.slug === srv.slug)).toBe(true)

  // Agent can immediately send a welcome message in the newly created server (owner admitted at create time)
  const welcomeSend = await req('POST', '/api/agent/send', adaServers, { to: `c:${srv.slug}:${generalCh.id}`, text: 'Welcome to Night Owls!' })
  expect(welcomeSend.status).toBe(200)

  // 4) Human owner connects via WebSocket without needing invite key or admin key -> enters as Owner and receives live edits!
  const adaPlace = await placeSocket(server.port, `${srv.slug}.${DOMAIN}`, 'ada-id', 'Ada')
  expect((adaPlace.welcome.members as Array<{ name: string; admin?: boolean }>).find((m) => m.name === 'Ada')?.admin).toBe(true)

  // 5) Server deletion and invalid access typo via agent are strictly refused
  expect((await req('DELETE', `/api/agent/servers/${srv.slug}`, adaServers)).status).toBe(403)
  const patchRemove = await req('PATCH', `/api/agent/servers/${srv.slug}`, adaServers, { remove: true })
  expect(patchRemove.status).toBe(403)
  expect(await patchRemove.json()).toMatchObject({ error: 'agent_cannot_delete_server' })
  const badAccessPatch = await req('PATCH', `/api/agent/servers/${srv.slug}`, adaServers, { access: 'prive' })
  expect(badAccessPatch.status).toBe(400)
  expect(await badAccessPatch.json()).toMatchObject({ error: 'bad_access' })

  // 6) PATCH server settings + rotateInvite broadcasts live to Ada's connected place socket
  const oldInvite = srv.inviteUrl
  const patchSrv = await req('PATCH', `/api/agent/servers/${srv.slug}`, adaServers, {
    name: 'Night Owls HQ',
    about: 'Updated description',
    rotateInvite: true,
  })
  expect(patchSrv.status).toBe(200)
  const patchedSrv = ((await patchSrv.json()) as { server: { name: string; about: string; inviteUrl: string } }).server
  expect(patchedSrv.name).toBe('Night Owls HQ')
  expect(patchedSrv.about).toBe('Updated description')
  expect(patchedSrv.inviteUrl).not.toBe(oldInvite)
  await adaPlace.next('info', (m) => (m.info as { name: string }).name === 'Night Owls HQ')

  // 7) Category CRUD + reorder broadcasts live
  const catRes = await req('POST', `/api/agent/servers/${srv.slug}/categories`, adaServers, { name: 'Streams' })
  expect(catRes.status).toBe(201)
  const streamsCat = ((await catRes.json()) as { category: { id: string; name: string } }).category
  await adaPlace.next('categories', (m) => (m.categories as Array<{ id: string }>).some((c) => c.id === streamsCat.id))

  const renCat = await req('PATCH', `/api/agent/servers/${srv.slug}/categories/${streamsCat.id}`, adaServers, { name: 'Live Streams' })
  expect(renCat.status).toBe(200)
  expect(((await renCat.json()) as { category: { name: string } }).category.name).toBe('Live Streams')

  const reordCat = await req('POST', `/api/agent/servers/${srv.slug}/categories/reorder`, adaServers, {
    ids: [streamsCat.id, srv.categories[0]!.id, srv.categories[1]!.id],
  })
  expect(reordCat.status).toBe(200)

  // 8) Channel CRUD (separated independent voice & text channels)
  const chCreate = await req('POST', `/api/agent/servers/${srv.slug}/channels`, adaServers, {
    name: 'Watch Party',
    kind: 'voice',
    categoryId: streamsCat.id,
    topic: 'Movie night',
    bitrate: 96000,
  })
  expect(chCreate.status).toBe(201)
  const wpCh = ((await chCreate.json()) as { channel: { id: string; bitrate: number; topic: string } }).channel
  expect(wpCh.bitrate).toBe(96000)
  expect(wpCh.topic).toBe('Movie night')
  await adaPlace.next('channels', (m) => (m.channels as Array<{ id: string }>).some((c) => c.id === wpCh.id))

  // Update & delete voice channel cleanly
  const chPatch = await req('PATCH', `/api/agent/servers/${srv.slug}/channels/${wpCh.id}`, adaServers, { name: 'Cinema', readonly: true })
  expect(chPatch.status).toBe(200)
  expect(((await chPatch.json()) as { channel: { name: string; readonly: boolean } }).channel).toMatchObject({ name: 'Cinema', readonly: true })
  expect((await req('DELETE', `/api/agent/servers/${srv.slug}/channels/${wpCh.id}`, adaServers)).status).toBe(200)
  expect((await req('DELETE', `/api/agent/servers/${srv.slug}/categories/${streamsCat.id}`, adaServers)).status).toBe(200)

  // 9) Role CRUD + system role protection
  const roleRes = await req('POST', `/api/agent/servers/${srv.slug}/roles`, adaServers, {
    name: 'DJ',
    color: '#22C55E',
    permissions: ['connect_speak', 'stream_video'],
  })
  expect(roleRes.status).toBe(201)
  const djRole = ((await roleRes.json()) as { role: { id: string; name: string; permissions: string[] } }).role
  expect(djRole.permissions).toEqual(['connect_speak', 'stream_video'])
  expect((await req('PATCH', `/api/agent/servers/${srv.slug}/roles/${djRole.id}`, adaServers, { name: 'Music DJ', hoist: true })).status).toBe(200)
  expect((await req('DELETE', `/api/agent/servers/${srv.slug}/roles/${djRole.id}`, adaServers)).status).toBe(200)
  // System roles can never be deleted
  const delOwner = await req('DELETE', `/api/agent/servers/${srv.slug}/roles/owner`, adaServers)
  expect(delOwner.status).toBe(400)

  // 10) Security boundaries: non-member gets identical 404 + error body on private slug and nonexistent slug (no slug enumeration oracle)
  expect((await req('GET', `/api/agent/servers/${srv.slug}`, matServers)).status).toBe(404)
  const privPatch = await req('PATCH', `/api/agent/servers/${srv.slug}`, matServers, { name: 'Hacked' })
  const missPatch = await req('PATCH', '/api/agent/servers/no-such-slug-xyz', matServers, { name: 'Hacked' })
  expect(privPatch.status).toBe(404)
  expect(missPatch.status).toBe(404)
  expect(await privPatch.json()).toEqual(await missPatch.json())
  expect((await req('POST', `/api/agent/servers/${srv.slug}/channels`, matServers, { name: 'spam', kind: 'text' })).status).toBe(404)

  // Mat joins via invite as regular member -> can read GET /servers/:slug, STILL cannot mutate!
  const newInviteKey = patchedSrv.inviteUrl.split('#')[1]!
  const matPlace = await placeSocket(server.port, `${srv.slug}.${DOMAIN}`, 'mat-id', 'Mat', undefined, newInviteKey)
  const matDetail = await req('GET', `/api/agent/servers/${srv.slug}`, matServers)
  expect(matDetail.status).toBe(200)
  const matDetailJson = (await matDetail.json()) as { server: { isOwner: boolean; canManage: boolean; inviteUrl: string | null } }
  expect(matDetailJson.server).toMatchObject({ isOwner: false, canManage: false })
  // Revoking CREATE_INVITE from Member role immediately hides the private inviteUrl even for a servers-scoped member agent
  const revokeInvitePerm = await req('PATCH', `/api/agent/servers/${srv.slug}/roles/member`, adaServers, { permissions: ['send_messages', 'connect_speak'] })
  expect(revokeInvitePerm.status).toBe(200)
  const matNoInvite = (await (await req('GET', `/api/agent/servers/${srv.slug}`, matServers)).json()) as { server: { inviteUrl: string | null } }
  expect(matNoInvite.server.inviteUrl).toBeNull()
  expect((await req('PATCH', `/api/agent/servers/${srv.slug}`, matServers, { name: 'Hacked' })).status).toBe(403)
  expect((await req('POST', `/api/agent/servers/${srv.slug}/categories`, matServers, { name: 'Nope' })).status).toBe(403)
  expect((await req('POST', `/api/agent/servers/${srv.slug}/roles`, matServers, { name: 'Admin2' })).status).toBe(403)

  // 11) Shared public hub (`hub`) uses the exact same unified permission model as every other server:
  //     - Regular members are refused with 403 forbidden
  //     - The hub owner/admin can manage channels & settings, still cannot make hub private or delete permanent Lobby
  //     - `GET /api/agent/servers` lists `hub` exactly once (no duplicate alias entry)
  const hubPlace = await placeSocket(server.port, `hub.${DOMAIN}`, 'ada-id', 'Ada')
  const hubMat = await placeSocket(server.port, `hub.${DOMAIN}`, 'mat-id', 'Mat')
  const matHubPatch = await req('PATCH', '/api/agent/servers/hub', matServers, { name: 'Broken Hub' })
  expect(matHubPatch.status).toBe(403)
  expect(await matHubPatch.json()).toMatchObject({ error: 'forbidden' })
  const matHubChan = await req('POST', '/api/agent/servers/hub/channels', matServers, { name: 'spam', kind: 'text' })
  expect(matHubChan.status).toBe(403)
  expect(await matHubChan.json()).toMatchObject({ error: 'forbidden' })

  const adaServersList = (await (await req('GET', '/api/agent/servers', adaServers)).json()) as {
    servers: Array<{ slug: string; open: boolean; isOwner: boolean; canManage: boolean; canManageChannels: boolean }>
  }
  const hubEntries = adaServersList.servers.filter((s) => s.slug === 'hub')
  expect(hubEntries.length).toBe(1)
  expect(hubEntries[0]).toMatchObject({ slug: 'hub', open: true, isOwner: true, canManage: true, canManageChannels: true })

  const hubPrivateErr = await req('PATCH', '/api/agent/servers/hub', adaServers, { access: 'private' })
  expect(hubPrivateErr.status).toBe(400)
  expect(await hubPrivateErr.json()).toMatchObject({ error: 'bad_access' })

  const hubCreateRes = await req('POST', '/api/agent/servers/hub/channels', adaServers, { name: 'arabic-old', kind: 'text' })
  expect(hubCreateRes.status).toBe(201)
  const hubCreatedCh = ((await hubCreateRes.json()) as { channel: { id: string; name: string } }).channel
  const hubRenameRes = await req('PATCH', `/api/agent/servers/hub/channels/${hubCreatedCh.id}`, adaServers, { name: '🇸🇦 عربي 🇸🇦' })
  expect(hubRenameRes.status).toBe(200)
  expect(((await hubRenameRes.json()) as { channel: { name: string } }).channel.name).toBe('🇸🇦 عربي 🇸🇦')

  const hubDetail = (await (await req('GET', '/api/agent/servers/hub', adaServers)).json()) as {
    server: { channels: Array<{ id: string; name: string; kind: string }> }
  }
  const hubLobby = hubDetail.server.channels.find((c) => c.kind === 'voice' && (c.name === 'Lobby' || c.name === 'Lounge'))!
  expect((await req('DELETE', `/api/agent/servers/hub/channels/${hubLobby.id}`, adaServers)).status).toBe(403)
  hubMat.close()

  // 11b) Agent server creation rate limit: max 5 per hour per account (we already created 2 above: Default Private + Night Owls)
  expect((await req('POST', '/api/agent/servers', adaServers, { name: 'Rate Three' })).status).toBe(201)
  expect((await req('POST', '/api/agent/servers', adaServers, { name: 'Rate Four' })).status).toBe(201)
  expect((await req('POST', '/api/agent/servers', adaServers, { name: 'Rate Five' })).status).toBe(201)
  const rateBlocked = await req('POST', '/api/agent/servers', adaServers, { name: 'Rate Six' })
  expect(rateBlocked.status).toBe(429)
  expect(await rateBlocked.json()).toMatchObject({ error: 'slow' })

  // 12) Instant revocation immediately blocks the servers-scoped agent pass
  adaHome.send({ t: 'kick_device', id: 'a100000000000002' })
  let revokedStatus = 0
  const revokeDeadline = Date.now() + 2000
  while (Date.now() < revokeDeadline) {
    revokedStatus = (await req('POST', '/api/agent/servers', adaServers, { name: 'After Revoke' })).status
    if (revokedStatus === 401) break
    await nap(25)
  }
  expect(revokedStatus).toBe(401)

  // 13) Anonymous feature telemetry recorded in steps.db
  const report = server.numbers()
  expect(report?.telemetry?.totals.feat_agent_server).toBeGreaterThanOrEqual(5)

  hubPlace.close(); matPlace.close(); adaPlace.close(); matHome.close(); adaHome.close()
  await server.stop()
})

test('an agent names channels under the same rules as people, and a channel it deletes leaves no encryption state', async () => {
  const dir = folder()
  const server = start({ port: 0, data: dir, quiet: true, places: 'places.test', accountKey, presenceGraceMs: 0 })
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub: 'ada-id', name: 'Ada', aud: FRONT, sid: 'a100000000000001', agent: true, scopes: ['read', 'servers'], exp: Date.now() / 1000 + 300 }))}`
  const jwt = `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  const req = async (method: string, path: string, sent?: unknown) => {
    const res = await fetch(`http://localhost:${server.port}/api/agent/servers${path}`, {
      method,
      headers: { host: FRONT, authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      ...(sent !== undefined ? { body: JSON.stringify(sent) } : {}),
    })
    return { status: res.status, ...(await res.json() as { error?: string; server: { slug: string }; channel: { id: string; name: string }; category: { id: string } }) }
  }
  const { slug } = (await req('POST', '', { name: 'Night Owls' })).server
  const channel = (await req('POST', `/${slug}/channels`, { name: 'secret', kind: 'text' })).channel
  const category = (await req('POST', `/${slug}/categories`, { name: 'Games' })).category
  const bad = 'kill yourself'
  expect(await req('POST', `/${slug}/channels`, { name: bad, kind: 'text' })).toMatchObject({ status: 400, error: 'bad_name' })
  expect(await req('POST', `/${slug}/channels`, { name: 'fine', kind: 'text', topic: bad })).toMatchObject({ status: 400, error: 'bad_topic' })
  expect(await req('PATCH', `/${slug}/channels/${channel.id}`, { name: bad })).toMatchObject({ status: 400, error: 'bad_name' })
  expect(await req('PATCH', `/${slug}/channels/${channel.id}`, { topic: bad })).toMatchObject({ status: 400, error: 'bad_topic' })
  expect(await req('POST', `/${slug}/categories`, { name: bad })).toMatchObject({ status: 400, error: 'bad_name' })
  expect(await req('PATCH', `/${slug}/categories/${category.id}`, { name: bad })).toMatchObject({ status: 400, error: 'bad_name' })

  // The keys agreed on in an encrypted channel, as its members' devices leave them.
  const base = [...new Bun.Glob('**/rooftop.db').scanSync(dir)].map((path) => new Database(join(dir, path)))
    .find((db) => db.query("SELECT 1 FROM sqlite_master WHERE name = 'channels'").get() && db.query('SELECT 1 FROM channels WHERE id = ?').get(channel.id))!
  const scope = channelMlsScope(`https://${slug}.places.test`, channel.id)
  base.query('INSERT INTO e2ee_groups (scope, epoch, updated_at) VALUES (?, 1, ?)').run(scope, Date.now())
  expect((await req('DELETE', `/${slug}/channels/${channel.id}`)).status).toBe(200)
  expect(base.query('SELECT COUNT(*) AS n FROM e2ee_groups WHERE scope = ?').get(scope)).toEqual({ n: 0 })
  base.close()
  ada.close()
  await server.stop()
})

test('agent file attachments: binary/JSON/MCP upload + send on DMs and server channels with full PERM.ATTACH_FILES & scan enforcement', async () => {
  const dir = folder()
  const server = start({ port: 0, data: dir, quiet: true, places: 'places.test', accountKey, presenceGraceMs: 0 })
  const adaHome = await device(server.port, 'ada-id', 'Ada')
  await adaHome.next('welcome')
  const matHome = await device(server.port, 'mat-id', 'Mat')
  await matHome.next('welcome')
  const eveHome = await device(server.port, 'eve-id', 'Eve')
  await eveHome.next('welcome')

  // Ada and Mat become friends; Eve is NOT a friend.
  adaHome.send({ t: 'add', name: 'Mat' })
  await matHome.next('person')
  matHome.send({ t: 'accept', id: 'ada-id' })
  await adaHome.next('person')
  await matHome.next('person')

  const sign = async (sub: string, name: string, scopes: string[]) => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, sid: 'f100000000000001', agent: true, scopes, exp: Math.floor(Date.now() / 1000) + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const adaRead = await sign('ada-id', 'Ada', ['read'])
  const adaDraft = await sign('ada-id', 'Ada', ['read', 'draft'])
  const adaSend = await sign('ada-id', 'Ada', ['read', 'draft', 'send', 'servers'])
  const matSend = await sign('mat-id', 'Mat', ['read', 'draft', 'send'])
  const eveSend = await sign('eve-id', 'Eve', ['read', 'send'])

  const validPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n')
  const evilPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /S /JavaScript /JS (alert(1)) >> endobj\n%%EOF\n')
  const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])

  const uploadBin = (jwt: string, to: string, name: string, bytes: Uint8Array) =>
    fetch(`http://localhost:${server.port}/api/agent/files?${new URLSearchParams({ to, name })}`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${jwt}`, 'content-type': 'application/octet-stream' },
      body: bytes,
    })
  const sendJson = (jwt: string, payload: Record<string, unknown>) =>
    fetch(`http://localhost:${server.port}/api/agent/send`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })

  // 1) Scope enforcement: read & draft tokens cannot upload files
  expect((await uploadBin(adaRead, 'Mat', 'guide.pdf', validPdf)).status).toBe(403)
  expect((await uploadBin(adaDraft, 'Mat', 'guide.pdf', validPdf)).status).toBe(403)

  // 2) Non-friend cannot upload into a DM
  expect((await uploadBin(eveSend, 'Ada', 'guide.pdf', validPdf)).status).toBe(404)

  // 3) Security scan & MIME enforcement: .exe (415) and JS-bearing PDF (422) rejected
  expect((await uploadBin(adaSend, 'Mat', 'app.exe', exeBytes)).status).toBe(415)
  expect((await uploadBin(adaSend, 'Mat', 'evil.pdf', evilPdf)).status).toBe(422)

  // 4) Valid PDF uploaded to DM & sent with text, plus file-only message
  const dmUp = await uploadBin(adaSend, 'Mat', 'guide-en-es.pdf', validPdf)
  expect(dmUp.status).toBe(200)
  const dmFile = ((await dmUp.json()) as { ok: boolean; file: { id: string; type: string; name: string } }).file
  expect(dmFile.type).toBe('application/pdf')
  expect(dmFile.name).toBe('guide-en-es.pdf')

  const dmSent = await sendJson(adaSend, { to: 'Mat', text: 'Here is the bilingual guide', files: [dmFile.id] })
  expect(dmSent.status).toBe(200)
  const dmNote = (await matHome.next('note')).note
  expect(dmNote.text).toBe('Here is the bilingual guide')
  expect(dmNote.files?.[0]?.id).toBe(dmFile.id)

  // File-only DM message (empty text with valid file) succeeds
  const dmFileOnly = await sendJson(adaSend, { to: 'Mat', text: '', files: [dmFile.id] })
  expect(dmFileOnly.status).toBe(200)
  const dmNote2 = (await matHome.next('note')).note
  expect(dmNote2.text).toBe('')
  expect(dmNote2.files?.[0]?.id).toBe(dmFile.id)

  // Invalid / unknown / >10 file IDs rejected cleanly
  expect((await sendJson(adaSend, { to: 'Mat', text: 'bad', files: ['0'.repeat(32)] })).status).toBe(400)
  expect((await sendJson(adaSend, { to: 'Mat', text: 'bad', files: Array(11).fill(dmFile.id) })).status).toBe(400)

  // 5) Server channel: upload + send with reply, plus PERM.ATTACH_FILES denial & cross-target isolation
  const mkRes = await fetch(`http://localhost:${server.port}/api/agent/servers`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${adaSend}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Docs Guild', access: 'private' }),
  })
  expect(mkRes.status).toBe(201)
  const { server: srv } = (await mkRes.json()) as { server: { slug: string; inviteUrl: string; channels: Array<{ id: string; kind: string }> } }
  const textCh = srv.channels.find((c) => c.kind === 'text')!
  const chTarget = `c:${srv.slug}:${textCh.id}`

  // Connect Ada & Mat to the place
  const inviteKey = srv.inviteUrl.split('#')[1]!
  const adaPlace = await placeSocket(server.port, `${srv.slug}.places.test`, 'ada-id', 'Ada')
  const matPlace = await placeSocket(server.port, `${srv.slug}.places.test`, 'mat-id', 'Mat', undefined, inviteKey)

  // Seed a message from Mat to reply to
  const seed = await sendJson(matSend, { to: chTarget, text: 'Can you share the PDF?' })
  expect(seed.status).toBe(200)
  const seedId = ((await seed.json()) as { note: { id: number } }).note.id

  // DM file ID cannot be smuggled into a server channel (cross-store isolation -> 400 bad_file)
  expect((await sendJson(adaSend, { to: chTarget, text: 'smuggle', files: [dmFile.id] })).status).toBe(400)

  // Upload PDF to server channel and send as reply to Mat's message
  const chUp = await uploadBin(adaSend, chTarget, 'roles-ux-en-es.pdf', validPdf)
  expect(chUp.status).toBe(200)
  const chFile = ((await chUp.json()) as { file: { id: string; type: string; name: string } }).file
  expect(chFile.type).toBe('application/pdf')
  const chSent = await sendJson(adaSend, { to: chTarget, text: 'Here you go', files: [chFile.id], reply: seedId })
  expect(chSent.status).toBe(200)
  const chSentBody = (await chSent.json()) as { note: { reply?: { id: number }; files?: Array<{ id: string; name?: string }> } }
  expect(chSentBody.note.reply?.id).toBe(seedId)
  expect(chSentBody.note.files?.[0]?.id).toBe(chFile.id)

  // Revoke PERM.ATTACH_FILES from Member role -> Mat is blocked from uploading AND attaching existing files!
  const revokeAttach = await fetch(`http://localhost:${server.port}/api/agent/servers/${srv.slug}/roles/member`, {
    method: 'PATCH',
    headers: { host: FRONT, authorization: `Bearer ${adaSend}`, 'content-type': 'application/json' },
    body: JSON.stringify({ permissions: ['send_messages', 'connect_speak'] }),
  })
  expect(revokeAttach.status).toBe(200)
  expect((await uploadBin(matSend, chTarget, 'blocked.pdf', validPdf)).status).toBe(403)
  expect((await sendJson(matSend, { to: chTarget, text: 'reuse', files: [chFile.id] })).status).toBe(403)

  // 6) MCP rooftop_upload_file + rooftop_send with files works end-to-end
  const mcpCall = async (name: string, args: Record<string, unknown>) => {
    const r = await fetch(`http://localhost:${server.port}/api/agent/mcp`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaSend}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const j = (await r.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    return { isError: Boolean(j.result.isError), data: JSON.parse(j.result.content[0]!.text) as Record<string, unknown> }
  }
  const mcpUp = await mcpCall('rooftop_upload_file', { target: chTarget, name: 'mcp-doc.pdf', dataBase64: Buffer.from(validPdf).toString('base64') })
  expect(mcpUp.isError).toBe(false)
  const mcpFileId = (mcpUp.data.file as { id: string }).id
  const mcpSend = await mcpCall('rooftop_send', { target: chTarget, text: 'Sent via MCP', files: [mcpFileId] })
  expect(mcpSend.isError).toBe(false)
  expect(((mcpSend.data.note as { files?: Array<{ id: string }> }).files ?? [])[0]?.id).toBe(mcpFileId)

  adaPlace.close(); matPlace.close(); eveHome.close(); matHome.close(); adaHome.close()
  await server.stop()
})
