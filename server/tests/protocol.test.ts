import { expect, test } from 'bun:test'
import { cleanMessageText, extractInvites, inviteInLink, inviteTargetName, replyImageId, replySnippet } from '../../shared/protocol'

test('cleanMessageText preserves multiline layout and leading indent while rejecting blanks', () => {
  expect(cleanMessageText('  bonjour  ')).toBe('bonjour')
  expect(cleanMessageText('   \n \t \n  ')).toBe('')
  const pasted = [
    'Voici la liste prête à copier-coller pour @Heri :',
    '',
    '  • 1. Decision : Liquid D1 (d1-2B, Liquid AI) — https://huggingface.co/LiquidAI/d1-2B',
    '  • 2. Embedding : EmbeddingGemma 2 (740M multimodal, Google) — https://huggingface.co/google/embeddinggemma-2',
    '',
  ].join('\r\n')
  expect(cleanMessageText(pasted)).toBe([
    'Voici la liste prête à copier-coller pour @Heri :',
    '',
    '  • 1. Decision : Liquid D1 (d1-2B, Liquid AI) — https://huggingface.co/LiquidAI/d1-2B',
    '  • 2. Embedding : EmbeddingGemma 2 (740M multimodal, Google) — https://huggingface.co/google/embeddinggemma-2',
  ].join('\n'))
  // Leading indent on line 1 of a pasted bullet list stays aligned with lines below.
  expect(cleanMessageText('\n  • 1. Un\n  • 2. Deux  \n')).toBe('  • 1. Un\n  • 2. Deux')
})

test('extractInvites turns Rooftop room, server, and friend links into clean native refs while leaving normal links untouched', () => {
  const roomFr = extractInvites('Viens dans lounge-demo, sur Rooftop : https://rooftop.gg/i/hub#i=inviteKeyDemo01&r=e6e586e2')
  expect(roomFr.text).toBe('')
  expect(roomFr.invites).toEqual([{
    kind: 'room',
    href: 'https://rooftop.gg/i/hub#i=inviteKeyDemo01&r=e6e586e2',
    place: 'hub',
    key: 'inviteKeyDemo01',
    roomId: 'e6e586e2',
    roomName: 'lounge-demo',
    serverName: 'Rooftop',
  }])
  expect(inviteTargetName(roomFr.invites[0]!)).toBe('lounge-demo')
  expect(replySnippet('Viens dans lounge-demo, sur Rooftop : https://rooftop.gg/i/hub#i=inviteKeyDemo01&r=e6e586e2')).toBe('Invitation · lounge-demo')

  const roomEn = extractInvites('Come to Lobby, on Rooftop: https://rooftop.gg/i/hub#i=abc123&r=999')
  expect(roomEn.text).toBe('')
  expect(roomEn.invites[0]?.roomName).toBe('Lobby')
  expect(roomEn.invites[0]?.serverName).toBe('Rooftop')

  const serverFr = extractInvites('Viens sur MonServeur : https://rooftop.gg/i/monserveur#secretKey')
  expect(serverFr.text).toBe('')
  expect(serverFr.invites).toEqual([{
    kind: 'server',
    href: 'https://rooftop.gg/i/monserveur#secretKey',
    place: 'monserveur',
    key: 'secretKey',
    serverName: 'MonServeur',
  }])

  const custom = extractInvites('Ramène toi on lance !\nhttps://rooftop.gg/i/hub#i=xyz&r=e6e586e2')
  expect(custom.text).toBe('Ramène toi on lance !')
  expect(custom.invites).toHaveLength(1)
  expect(custom.invites[0]?.roomId).toBe('e6e586e2')

  const friend = extractInvites('Ajoute mon pote https://rooftop.gg/i/@Heri')
  expect(friend.text).toBe('Ajoute mon pote')
  expect(friend.invites).toEqual([{ kind: 'friend', href: 'https://rooftop.gg/i/@Heri', pseudo: 'Heri' }])

  const external = 'Voici la liste :\n\n  • 1. Decision : https://huggingface.co/LiquidAI/d1-2B\n  • 2. Runtime : https://github.com/ggml-org/llama.cpp'
  expect(extractInvites(external)).toEqual({ text: external, invites: [] })
  expect(inviteInLink('https://example.com/i/not-rooftop#r=123')).toBeNull()

  const regional = extractInvites('https://rooftop.gg/i/central-legend.ap#secretKey')
  expect(regional.text).toBe('')
  expect(regional.invites).toEqual([{
    kind: 'server',
    href: 'https://rooftop.gg/i/central-legend.ap#secretKey',
    place: 'central-legend.ap',
    key: 'secretKey',
  }])
  expect(inviteInLink('https://rooftop.gg/i/a.b.c#secretKey')).toBeNull()
})

test('VoiceState supports optional noClips and recording flags', () => {
  const withFlags: import('../../shared/protocol').VoiceState = {
    channel: 'voice-1',
    muted: false,
    deafened: false,
    noClips: true,
    recording: true,
  }
  const serialized = JSON.stringify(withFlags)
  expect(JSON.parse(serialized)).toEqual({
    channel: 'voice-1',
    muted: false,
    deafened: false,
    noClips: true,
    recording: true,
  })
})

test('replyImageId picks the first non-spoiler image attachment for reply thumbnails', () => {
  expect(replyImageId(undefined)).toBeUndefined()
  expect(replyImageId([])).toBeUndefined()
  expect(replyImageId([
    { id: 'doc1', type: 'application/pdf' },
    { id: 'sp1', type: 'image/png', spoiler: true },
    { id: 'img1', type: 'image/webp' },
    { id: 'img2', type: 'image/jpeg' },
  ])).toBe('img1')
  expect(replyImageId([{ id: 'sp1', type: 'image/png', spoiler: true }])).toBeUndefined()
})
