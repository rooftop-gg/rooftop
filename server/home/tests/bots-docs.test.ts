import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MCP_TOOLS } from '../agent-mcp'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const DOC_PATH = join(ROOT, 'docs', 'bots-and-migration.md')

describe('docs/bots-and-migration.md MCP parity', () => {
  test('lists every exported MCP tool name and exact tool count from server/home/agent-mcp.ts', () => {
    const doc = readFileSync(DOC_PATH, 'utf8')
    expect(doc).toContain(`${MCP_TOOLS.length} built-in tools`)
    for (const tool of MCP_TOOLS) {
      expect(doc).toContain('`' + tool.name + '`')
    }
  })
})
