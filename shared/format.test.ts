import { expect, test } from 'bun:test'
import cases from './format.cases.json'
import { format, hasFormat, highlightCode, htmlToMarkdown, markup } from './format'

test('a line reads the few signs of the chat, the same cases as the native app', () => {
  for (const [text, want] of cases as [string, string][]) expect([text, markup(format(text))]).toEqual([text, want])
})

test('a line without any sign is drawn as it was', () => {
  expect(hasFormat('salut tout le monde')).toBe(false)
  expect(hasFormat('2026 est une bonne année')).toBe(false)
  expect(hasFormat('**oui**')).toBe(true)
  expect(hasFormat('# Titre')).toBe(true)
  expect(hasFormat('-# Note')).toBe(true)
  expect(hasFormat('- item')).toBe(true)
  expect(hasFormat('1. item')).toBe(true)
  expect(hasFormat('__souligné__')).toBe(true)
  expect(hasFormat('>>> citation')).toBe(true)
})

test('highlightCode tokenizes keywords, strings, comments, numbers, and types', () => {
  const src = 'const x = 42 // comment\nconst s: String = "hello"'
  const tokens = highlightCode(src, 'ts')
  expect(tokens.some((tok) => tok.kind === 'keyword' && tok.text === 'const')).toBe(true)
  expect(tokens.some((tok) => tok.kind === 'number' && tok.text === '42')).toBe(true)
  expect(tokens.some((tok) => tok.kind === 'comment' && tok.text === '// comment')).toBe(true)
  expect(tokens.some((tok) => tok.kind === 'type' && tok.text === 'String')).toBe(true)
  expect(tokens.some((tok) => tok.kind === 'string' && tok.text === '"hello"')).toBe(true)
  // Hash comments enabled for python/bash
  const py = highlightCode('# note\ndef foo(): return 1', 'py')
  expect(py.some((tok) => tok.kind === 'comment' && tok.text === '# note')).toBe(true)
  expect(py.some((tok) => tok.kind === 'keyword' && tok.text === 'def')).toBe(true)
})

test('htmlToMarkdown preserves lists, paragraphs, inline styles, code blocks, quotes, headings, and links', () => {
  const rich = `
    <p>Voici le plan pour cette semaine :</p>
    <ol>
      <li>
        <strong>Phase 1</strong> : <em>préparation</em>
        <ul>
          <li>Vérifier les <code>logs</code></li>
          <li>Mettre à jour la doc</li>
        </ul>
      </li>
      <li><strong>Phase 2</strong> : déploiement</li>
    </ol>
    <p>En résumé, tout est prêt !</p>
  `
  expect(htmlToMarkdown(rich)).toBe(
    'Voici le plan pour cette semaine :\n\n1. **Phase 1** : *préparation*\n  - Vérifier les `logs`\n  - Mettre à jour la doc\n2. **Phase 2** : déploiement\n\nEn résumé, tout est prêt !',
  )

  const cf =
    'Version:0.9\r\nStartFragment:00000100\r\n<html><head><style>body{color:red}</style></head><body><!--StartFragment--><p>Tom &amp; Jerry &mdash; <b>&quot;hello&quot;</b> &lt;3 &#x2764;</p><!--EndFragment--></body></html>'
  expect(htmlToMarkdown(cf)).toBe('Tom & Jerry — **"hello"** <3 ❤')

  const mixed = `
    <h1>Titre</h1>
    <blockquote><p>Citation</p></blockquote>
    <pre><code class="language-ts">\nconst x = 1;\n</code></pre>
    <p>Voir <a href="https://rooftop.gg/docs?a=1&amp;b=2">la doc</a> ou <a href="https://rooftop.gg/">https://rooftop.gg</a> et <span style="font-weight: 700;">gras</span> + <span style="font-style: italic;">italique</span> + <del>barré</del>.</p>
  `
  expect(htmlToMarkdown(mixed)).toBe(
    '# Titre\n\n> Citation\n\n```ts\nconst x = 1;\n```\n\nVoir [la doc](https://rooftop.gg/docs?a=1&b=2) ou https://rooftop.gg/ et **gras** + *italique* + ~~barré~~.',
  )
})

test('htmlToMarkdown falls back to null for plain or VS Code clipboard HTML', () => {
  const vscode = `<meta charset='utf-8'><div style="color: #d4d4d4;background-color: #1e1e1e;font-family: 'Droid Sans Mono', 'monospace', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;"><div><span style="color: #569cd6; font-weight: bold;">const</span><span style="color: #d4d4d4;"> x = </span><span style="color: #b5cea8;">42</span>;</div></div>`
  expect(htmlToMarkdown(vscode)).toBeNull()
  expect(htmlToMarkdown('<meta charset="utf-8"><span>Plain text</span>')).toBeNull()
  expect(htmlToMarkdown('<b style="font-weight:normal;" id="docs-internal-guid-1"><p>Single plain paragraph</p></b>')).toBeNull()
  expect(htmlToMarkdown('<p>Para 1</p><p>Para 2</p>')).toBe('Para 1\n\nPara 2')
})
