import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENT_SCOPES } from './account'
import { PERM_NAME_BITS } from './roles'
import {
  WEBHOOK_CONTENT_MAX,
  WEBHOOK_EMBED_DESC_MAX,
  WEBHOOK_EMBED_FIELD_NAME_MAX,
  WEBHOOK_EMBED_FIELD_VALUE_MAX,
  WEBHOOK_EMBED_FIELDS_MAX,
  WEBHOOK_EMBED_FOOTER_MAX,
  WEBHOOK_EMBED_TITLE_MAX,
  WEBHOOK_EMBED_TOTAL_CHARS_MAX,
  WEBHOOK_EMBEDS_MAX,
  WEBHOOK_GITHUB_MAX_BODY_BYTES,
  WEBHOOK_ICONS,
  WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_MAX_PER_CHANNEL,
  WEBHOOK_MAX_PER_SPACE,
  WEBHOOK_NAME_MAX,
  WEBHOOK_URL_MAX,
  WEBHOOK_WORKFLOW_ERROR_MAX,
  WEBHOOK_WORKFLOW_STEP_INFO_MAX,
  WEBHOOK_WORKFLOW_STEP_NAME_MAX,
  WEBHOOK_WORKFLOW_STEPS_MAX,
} from './webhooks'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DOC_PATH = join(ROOT, 'docs', 'bots-and-migration.md')

describe('docs/bots-and-migration.md parity', () => {
  test('exists, is linked from README.md, and stays free of external studio coupling', () => {
    expect(existsSync(DOC_PATH)).toBe(true)
    const doc = readFileSync(DOC_PATH, 'utf8')
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
    expect(readme).toContain('docs/bots-and-migration.md')
    expect(doc).not.toMatch(/github\.com\/(?!rooftop-gg\/)/)
    for (const rel of ['cryptography.md', '../LICENSE', '../LICENSES/Apache-2.0.txt', '../LICENSES/AGPL-3.0-only.txt']) {
      expect(existsSync(resolve(dirname(DOC_PATH), rel))).toBe(true)
    }
  })

  test('matches shared/webhooks.ts constants and curated icon allowlist (field-anchored)', () => {
    const doc = readFileSync(DOC_PATH, 'utf8')
    expect(doc).toMatch(new RegExp(`max\\s+\\*{0,2}32 KB\\*{0,2}\\s*\\(\`${WEBHOOK_MAX_BODY_BYTES}\`\\s+bytes\\)`))
    expect(doc).toMatch(new RegExp(`\\*{0,2}1 MB\\*{0,2}\\s*\\(\`${WEBHOOK_GITHUB_MAX_BODY_BYTES}\`\\s+bytes\\)\\s+for\\s+\`/github\``))
    expect(doc).toMatch(new RegExp(`max\\s+\\*{0,2}${WEBHOOK_MAX_PER_CHANNEL}\\*{0,2}\\s+webhooks per channel`))
    expect(doc).toMatch(new RegExp(`\\*{0,2}${WEBHOOK_MAX_PER_SPACE}\\*{0,2}\\s+per server`))
    expect(doc).toMatch(new RegExp(`\`username\`[^\\n]*<=\\s*\\*{0,2}${WEBHOOK_NAME_MAX}\\*{0,2}`))
    expect(doc).toMatch(new RegExp(`\`content\`[^\\n]*<=\\s*\\*{0,2}${WEBHOOK_CONTENT_MAX}\\*{0,2}`))
    expect(doc).toMatch(new RegExp(`\`embeds\`[^\\n]*up to\\s+\\*{0,2}${WEBHOOK_EMBEDS_MAX}\\*{0,2}\\s+embed cards`))
    expect(doc).toMatch(new RegExp(`<=\\s*\\*{0,2}${WEBHOOK_EMBED_TOTAL_CHARS_MAX}\\*{0,2}\\s+total characters`))
    expect(doc).toMatch(new RegExp(`\`title\`\\s*\\(<=\\s*\\*{0,2}${WEBHOOK_EMBED_TITLE_MAX}\\*{0,2}\\)`))
    expect(doc).toMatch(new RegExp(`\`description\` or \`message\`\\s*\\(<=\\s*\\*{0,2}${WEBHOOK_EMBED_DESC_MAX}\\*{0,2}\\)`))
    expect(doc).toMatch(new RegExp(`\`footer\`[^\\n]*<=\\s*\\*{0,2}${WEBHOOK_EMBED_FOOTER_MAX}\\*{0,2}\\)`))
    expect(doc).toMatch(new RegExp(`\`url\` or \`linkUrl\`\\s*\\(<=\\s*\\*{0,2}${WEBHOOK_URL_MAX}\\*{0,2},`))
    expect(doc).toMatch(new RegExp(`\`fields\`[^\\n]*up to\\s+\\*{0,2}${WEBHOOK_EMBED_FIELDS_MAX}\\*{0,2}\\s+fields`))
    expect(doc).toMatch(new RegExp(`\`name\`\\s*<=\\s*\\*{0,2}${WEBHOOK_EMBED_FIELD_NAME_MAX}\\*{0,2}`))
    expect(doc).toMatch(new RegExp(`\`value\`\\s*<=\\s*\\*{0,2}${WEBHOOK_EMBED_FIELD_VALUE_MAX}\\*{0,2}`))
    expect(doc).toMatch(new RegExp(`<=\\s*\\*{0,2}${WEBHOOK_WORKFLOW_STEPS_MAX}\\*{0,2}\\s+steps`))
    expect(doc).toMatch(new RegExp(`step \`name\`\\s*<=\\s*\\*{0,2}${WEBHOOK_WORKFLOW_STEP_NAME_MAX}\\*{0,2}`))
    expect(doc).toMatch(new RegExp(`\`info\`\\s*<=\\s*\\*{0,2}${WEBHOOK_WORKFLOW_STEP_INFO_MAX}\\*{0,2}`))
    expect(doc).toMatch(new RegExp(`\`error\`\\s*<=\\s*\\*{0,2}${WEBHOOK_WORKFLOW_ERROR_MAX}\\*{0,2}\\)`))
    expect(doc).toContain(`${WEBHOOK_ICONS.length}-icon curated allowlist`)
    for (const icon of WEBHOOK_ICONS) {
      expect(doc).toContain('`' + icon + '`')
    }
  })

  test('matches AGENT_SCOPES, PERM_NAME_BITS, and core routes without stale paths', () => {
    const doc = readFileSync(DOC_PATH, 'utf8')
    expect(doc).toContain(`(${AGENT_SCOPES.length} total)`)
    for (const scope of AGENT_SCOPES) {
      expect(doc).toContain('`' + scope + '`')
    }
    const permNames = Object.keys(PERM_NAME_BITS)
    expect(doc).toContain(`${permNames.length} named permissions`)
    for (const perm of permNames) {
      expect(doc).toContain('`' + perm + '`')
    }
    expect(doc).toContain('/api/webhooks/:id/:token')
    expect(doc).toContain('/api/webhooks/:id/:token/messages/:msgId')
    expect(doc).toContain('/api/webhooks/:id/:token/github')
    expect(doc).toContain('POST /api/agent/mcp')
    expect(doc).toContain('DELETE /servers/:slug/emojis/:emojiId')
    expect(doc).toContain('[Shipped]')
    expect(doc).toContain('[Not yet shipped]')
  })
})
