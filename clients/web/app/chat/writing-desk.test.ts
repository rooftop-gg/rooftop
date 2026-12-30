import { expect, test } from 'bun:test'
import { writingDesk, type WritingDesk } from './writing-desk'

const desk = (): { gone: string[]; one: WritingDesk<string, { id: number }, string> } => {
  const gone: string[] = []
  return { gone, one: writingDesk<string, { id: number }, string>((file) => gone.push(file)) }
}

test('files put in for one conversation are never in another, and leave once', () => {
  const { gone, one } = desk()
  one.add('dm:nora', 'plan.png')
  one.add('dm:sam', 'song.ogg')
  one.add('dm:nora', 'notes.txt')
  expect(one.files('dm:nora')).toEqual(['plan.png', 'notes.txt'])
  expect(one.files('dm:sam')).toEqual(['song.ogg'])
  expect(one.files('room:lobby')).toEqual([])
  expect(one.take('dm:nora')).toEqual(['plan.png', 'notes.txt'])
  // Sent twice in a row (two presses on Enter), the second message has no file.
  expect(one.take('dm:nora')).toEqual([])
  expect(one.files('dm:sam')).toEqual(['song.ogg'])
  // What leaves with a message is still needed: only what is taken back is let go.
  expect(gone).toEqual([])
})

test('a file taken back lets go of that one, in that conversation', () => {
  const { gone, one } = desk()
  for (const file of ['a', 'b', 'c']) one.add('dm:nora', file)
  one.add('dm:sam', 'a')
  one.drop('dm:nora', 1)
  expect(one.files('dm:nora')).toEqual(['a', 'c'])
  one.drop('dm:nora')
  expect(one.files('dm:nora')).toEqual([])
  expect(gone).toEqual(['b', 'a', 'c'])
  expect(one.files('dm:sam')).toEqual(['a'])
})

test('two conversations each keep the message they answer, even with the same number', () => {
  const { one } = desk()
  one.answer('dm:nora', { id: 7 })
  one.answer('dm:sam', { id: 7 })
  one.answer('dm:nora', null)
  expect(one.reply('dm:nora')).toBeNull()
  expect(one.reply('dm:sam')).toEqual({ id: 7 })
})

test('without a conversation on screen, nothing is kept', () => {
  const { one } = desk()
  one.add('', 'plan.png')
  one.answer('', { id: 7 })
  expect(one.files('')).toEqual([])
  expect(one.reply('')).toBeNull()
})

test('a friend gone clears theirs; signed out, nothing stays', () => {
  const { gone, one } = desk()
  one.add('dm:nora', 'plan.png')
  one.answer('dm:nora', { id: 1 })
  one.add('dm:sam', 'song.ogg')
  one.answer('dm:sam', { id: 2 })
  one.clear('dm:nora')
  expect(one.files('dm:nora')).toEqual([])
  expect(one.reply('dm:nora')).toBeNull()
  expect(one.files('dm:sam')).toEqual(['song.ogg'])
  one.clear()
  expect(one.files('dm:sam')).toEqual([])
  expect(one.reply('dm:sam')).toBeNull()
  expect(gone).toEqual(['plan.png', 'song.ogg'])
})

test('a line being rewritten waits for its own conversation, and goes with a sign-out', () => {
  const { one } = desk()
  one.rewrite('dm:nora', 'à demain')
  one.rewrite('', 'perdu')
  expect([one.edit('dm:nora'), one.edit('dm:sam'), one.edit('')]).toEqual(['à demain', null, null])
  one.rewrite('dm:nora', null)
  expect(one.edit('dm:nora')).toBeNull()
  one.rewrite('dm:sam', 'à lundi')
  one.clear()
  expect(one.edit('dm:sam')).toBeNull()
})
