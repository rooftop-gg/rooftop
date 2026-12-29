import { expect, test } from 'bun:test'
import { typesHere } from './paste-anywhere'

test('a picture pasted on the page or a line goes to the conversation; a field one types in keeps its paste', () => {
  expect(typesHere({ tagName: 'BODY' })).toBe(false)
  expect(typesHere({ tagName: 'P' })).toBe(false)
  expect(typesHere({ tagName: 'BUTTON' })).toBe(false)
  expect(typesHere({ tagName: 'INPUT', type: 'checkbox' })).toBe(false)
  expect(typesHere(null)).toBe(false)
  expect(typesHere({ tagName: 'TEXTAREA' })).toBe(true)
  expect(typesHere({ tagName: 'INPUT', type: 'search' })).toBe(true)
  expect(typesHere({ tagName: 'input', type: '' })).toBe(true)
  expect(typesHere({ tagName: 'DIV', isContentEditable: true })).toBe(true)
})
