import type { AgentScope } from '../../shared/account'
import { PERM_NAME_BITS } from '../../shared/roles'
import { readBoundedBytes } from './agent-body'
import type { AgentObs } from './agent-obs'

/**
 * Hardened stateless Streamable HTTP MCP server for Rooftop (`POST /api/agent/mcp`,
 * proxied seamlessly at `https://rooftop.gg/mcp` with automatic `rta_` -> ES256 pass exchange).
 *
 * Security invariants:
 * - POST-only (405 on GET/PUT/DELETE): zero server-side SSE session memory DoS.
 * - Origin validation (MCP Streamable HTTP spec): rejects cross-origin browser requests (403).
 * - Query-string secret rejection (400): tokens must travel strictly in `Authorization: Bearer`.
 * - Streaming body cap: 64 KiB anonymous / 6 MiB authenticated for base64 server media (413) + max 10 JSON-RPC requests per batch (-32600).
 * - Fail-closed authentication: an invalid/revoked Bearer token ALWAYS returns HTTP 401
 *   (never degrades silently to anonymous).
 * - Scope-filtered `tools/list` + per-call scope enforcement on every private tool.
 * - Every private tool delegates straight to the hardened `/api/agent/*` dispatcher (single source
 *   of truth for validation, RBAC, hub protection, 5/hour server cap, atomic rollback, and no-delete).
 * - Zero server deletion tool; `remove` is rejected even if smuggled in `rooftop_server_update`.
 */

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_MCP_BODY_ANON = 64 * 1024
const MAX_MCP_BODY_AUTH = 6 * 1024 * 1024
const MAX_MCP_BATCH = 10
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/

const AGENT_DOCS_URL = 'https://rooftop.gg/agent/SKILL.md'
const AI_PAGE_URL = 'https://rooftop.gg/ai'
const SETTINGS_URL = 'https://rooftop.gg/app/settings/agent'

const PUBLIC_GUIDE_TEXT = `# Rooftop Remote MCP Server

Rooftop exposes your account, DMs, groups, server text channels, and server setup over Streamable HTTP MCP (\`https://rooftop.gg/mcp\`).

## Connect with your personal revocable token
1. Pair or create a scoped agent token at ${SETTINGS_URL} (or follow ${AGENT_DOCS_URL} for zero-secret browser pairing).
2. Add Rooftop MCP with your \`Authorization: Bearer <rta_...>\` header (never put tokens in URLs or chat):
   \`claude mcp add --transport http rooftop https://rooftop.gg/mcp --header "Authorization: Bearer $ROOFTOP_AGENT_TOKEN"\`
3. Revoke anytime in 1 click at ${SETTINGS_URL}.

## Scopes & hard safety rules
- \`read\`: profile, unread messages, DMs, groups, readable server text channels, and server list/details (private invite links stay hidden without \`servers\`).
- \`draft\`: pre-fills a live reply draft inside your open Rooftop composer bar (nothing is sent until you press Enter).
- \`send\`: sends messages to DMs, groups, or writable server text channels. Always confirm recipient and text with the user first.
- \`servers\` (opt-in): creates private-by-default servers (max 5/hour) and manages categories, independent text/voice channels, roles, settings, and invites.
- Agents can NEVER delete a server, transfer ownership, or modify the public Rooftop Hub.
- Full docs: ${AI_PAGE_URL} · Raw skill: ${AGENT_DOCS_URL}`

export interface McpToolDef {
  name: string
  title: string
  description: string
  requiredScope: AgentScope | null
  inputSchema: Record<string, unknown>
  annotations: {
    readOnlyHint: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint: boolean
  }
}

const ROLE_PERM_LIST = Object.keys(PERM_NAME_BITS).join(', ')

export const MCP_TOOLS: readonly McpToolDef[] = [
  {
    name: 'rooftop_guide',
    title: 'Rooftop MCP setup & safety guide',
    description: 'Explains how to connect a scoped Rooftop agent token, available permissions (read, draft, send, servers), and safety rules. Works with or without authentication.',
    requiredScope: null,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_whoami',
    title: 'Account overview & conversations',
    description: 'Returns your Rooftop account, granted scopes, unread totals, friends, groups, readable server text channels, and active drafts.',
    requiredScope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_unread',
    title: 'Read unread messages',
    description: 'Returns all unread DMs, groups, and non-muted server text channels with their recent unread messages.',
    requiredScope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_thread',
    title: 'Read a conversation thread',
    description: 'Reads recent messages from a DM (friend name/id), group (name or g:id), or server text channel ("Server/#channel", "#channel", or "c:<slug>:<channelId>").',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Friend name/id, group name/id, or server text channel ("Server/#channel", "#channel", or "c:<slug>:<channelId>").' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Number of messages to return (default 30, max 100).' },
        before: { type: 'integer', minimum: 1, description: 'Optional message ID cursor for older messages.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_search',
    title: 'Search Rooftop messages',
    description: 'Searches across all your DMs, groups, and readable server text channels.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'Search text.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum hits (default 20, max 50).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_mark_read',
    title: 'Mark conversation read',
    description: 'Marks a DM, group, or server text channel as read across all your devices.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Friend name/id, group name/id, or server text channel.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_draft',
    title: 'Pre-fill a reply draft in Rooftop',
    description: 'Places a live draft directly inside the user\'s open Rooftop composer bar without sending it (the user reviews and presses Enter). Pass empty text to clear an existing draft.',
    requiredScope: 'draft',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Friend name/id, group name/id, or writable server text channel.' },
        text: { type: 'string', description: 'Draft message text (empty string clears the draft).' },
        reply: { type: 'integer', minimum: 1, description: 'Optional message ID to reply to.' },
      },
      required: ['target', 'text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_upload_file',
    title: 'Upload a file attachment',
    description: 'Uploads a PDF, image, video, or document (base64, max 4 MiB over MCP; use HTTP POST /api/agent/files for larger binaries) for a DM, group, or writable server text channel, returning a file ID to pass to rooftop_send. Runs full antivirus and permission checks.',
    requiredScope: 'send',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Friend name/id, group name/id, or writable server text channel.' },
        name: { type: 'string', minLength: 1, description: 'Filename including extension (e.g. "report.pdf", "shot.png").' },
        dataBase64: { type: 'string', minLength: 1, description: 'Base64-encoded file bytes (max 4 MiB over MCP).' },
        width: { type: 'integer', minimum: 1, maximum: 20000, description: 'Optional image/video width in pixels.' },
        height: { type: 'integer', minimum: 1, maximum: 20000, description: 'Optional image/video height in pixels.' },
      },
      required: ['target', 'name', 'dataBase64'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'rooftop_send',
    title: 'Send a Rooftop message',
    description: 'Sends a message (text and/or uploaded file IDs from rooftop_upload_file) as the user to a DM, group, or writable server text channel. Always show the exact recipient, text, and attachments to the user and get explicit approval before calling.',
    requiredScope: 'send',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Friend name/id, group name/id, or writable server text channel.' },
        text: { type: 'string', description: 'Message text to send (optional when files are attached).' },
        files: {
          type: 'array',
          items: { type: 'string', pattern: '^[a-f0-9]{32}$' },
          maxItems: 10,
          description: 'Optional list of file IDs returned by rooftop_upload_file for the same target.',
        },
        reply: { type: 'integer', minimum: 1, description: 'Optional message ID to reply to.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'rooftop_servers_list',
    title: 'List Rooftop servers',
    description: 'Lists Rooftop servers you own or belong to, including your management permissions on each server.',
    requiredScope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_server_get',
    title: 'Inspect a Rooftop server',
    description: 'Returns a server\'s settings (including icon, banner, website, and rules), categories, independent text and voice channels, roles (with permission names), custom emojis, and invite link (private #key invite only returned when token has servers scope and caller may invite).',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug (e.g. "raid-squad").' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_server_create',
    title: 'Create a new Rooftop server',
    description: 'Creates a new Rooftop server owned by your account (defaults to access="private", max 5 creations/hour, atomic rollback on error). Supports one-shot categories, independent text/voice channels, AFK voice channel, and custom roles.',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Server name.' },
        access: { type: 'string', enum: ['private', 'public'], description: 'Server visibility (defaults to "private").' },
        about: { type: 'string', description: 'Short server description.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional discovery tags.' },
        site: { type: 'string', description: 'Optional server website URL.' },
        rules: { type: 'string', description: 'Optional server rules text.' },
        afkTimeoutSecs: { type: 'integer', minimum: 60, maximum: 3600, description: 'Optional AFK auto-move timeout in seconds (60..3600).' },
        lang: { type: 'string', enum: ['fr', 'en'], description: 'Language for default starter channels if categories are omitted.' },
        categories: {
          type: 'array',
          description: 'Optional declarative categories and channels.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              channels: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    kind: { type: 'string', enum: ['text', 'voice'] },
                    topic: { type: 'string' },
                    readonly: { type: 'boolean' },
                    access: { type: 'string', enum: ['all', 'roles', 'key'] },
                    bitrate: { type: 'number' },
                    muteOnJoin: { type: 'boolean' },
                    tags: { type: 'array', items: { type: 'string' } },
                    afk: { type: 'boolean', description: 'Voice channel only: sets as the server AFK channel.' },
                  },
                  required: ['name', 'kind'],
                },
              },
            },
            required: ['name'],
          },
        },
        roles: {
          type: 'array',
          description: `Optional custom roles. Valid permissions: ${ROLE_PERM_LIST}.`,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              color: { type: 'string', description: '#RRGGBB hex color.' },
              badge: { type: 'string' },
              hoist: { type: 'boolean' },
              permissions: { type: 'array', items: { type: 'string' } },
              perms: { type: 'integer' },
            },
            required: ['name'],
          },
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'rooftop_server_update',
    title: 'Update Rooftop server settings',
    description: 'Updates settings of a server where you are owner/admin (name, about, access, tags, site, rules, afkChannelId, afkTimeoutSecs, rotateInvite). Can NEVER delete a server.',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        name: { type: 'string' },
        about: { type: 'string' },
        access: { type: 'string', enum: ['private', 'public'] },
        tags: { type: 'array', items: { type: 'string' } },
        site: { type: 'string' },
        rules: { type: 'string' },
        afkChannelId: { type: ['string', 'null'] },
        afkTimeoutSecs: { type: 'integer', minimum: 60, maximum: 3600 },
        rotateInvite: { type: 'boolean', description: 'Set true to rotate the private invite key (confirm with user first).' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'rooftop_server_media',
    title: 'Set or clear server icon & banner',
    description: 'Uploads/replaces or clears the icon (PNG/JPEG/WebP/GIF, max 2 MB) or banner (recommended 1500x500 PNG/JPEG/WebP, max 4 MB) of a server where you are owner/admin. Updates live for connected members.',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        action: { type: 'string', enum: ['set_icon', 'clear_icon', 'set_banner', 'clear_banner'] },
        dataBase64: { type: 'string', description: 'Required for set_icon and set_banner: raw base64 or data:image/...;base64,... image payload.' },
      },
      required: ['slug', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'rooftop_emoji_manage',
    title: 'Manage custom server emojis',
    description: 'Lists, adds (PNG/JPEG/WebP/GIF, max 512 KB, name 2..32 lowercase letters/digits/underscores), or deletes custom emojis on a server where you are owner/admin. Updates live for connected members.',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        action: { type: 'string', enum: ['list', 'add', 'delete'] },
        name: { type: 'string', description: 'Required for add: emoji shortcode without colons (e.g. "gg_wp").' },
        dataBase64: { type: 'string', description: 'Required for add: raw base64 or data:image/...;base64,... image payload (<= 512 KB).' },
        emojiId: { type: 'string', description: 'Required for delete: custom emoji id (e.g. "e_...").' },
      },
      required: ['slug', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'rooftop_category_manage',
    title: 'Manage server categories',
    description: 'Creates, renames, reorders, or deletes a category on a server where you have permission (deleting a category keeps its channels uncategorized).',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        action: { type: 'string', enum: ['create', 'rename', 'reorder', 'delete'] },
        categoryId: { type: 'string', description: 'Required for rename and delete.' },
        name: { type: 'string', description: 'Required for create and rename.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Required for reorder.' },
      },
      required: ['slug', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'rooftop_channel_manage',
    title: 'Manage server text & voice channels',
    description: 'Creates, updates, reorders, or deletes an independent text or voice channel on a server where you have permission. Confirm with the user before deleting an existing channel.',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        action: { type: 'string', enum: ['create', 'update', 'reorder', 'delete'] },
        channelId: { type: 'string', description: 'Required for update and delete.' },
        name: { type: 'string' },
        kind: { type: 'string', enum: ['text', 'voice'], description: 'Required for create and reorder.' },
        categoryId: { type: ['string', 'null'] },
        topic: { type: 'string' },
        readonly: { type: 'boolean' },
        access: { type: 'string', enum: ['all', 'roles', 'key'] },
        bitrate: { type: 'number' },
        muteOnJoin: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
        stylePolicy: { type: 'string' },
        afk: { type: 'boolean', description: 'On create with kind="voice" (admin only): sets as server AFK channel.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Required for reorder.' },
      },
      required: ['slug', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'rooftop_role_manage',
    title: 'Manage server roles',
    description: `Creates, updates, reorders, or deletes a custom server role on a server where you have permission. Valid permissions: ${ROLE_PERM_LIST}. Confirm with the user before deleting an existing role.`,
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        action: { type: 'string', enum: ['create', 'update', 'reorder', 'delete'] },
        roleId: { type: 'string', description: 'Required for update and delete.' },
        name: { type: 'string' },
        color: { type: 'string', description: '#RRGGBB hex color.' },
        badge: { type: 'string' },
        hoist: { type: 'boolean' },
        permissions: { type: 'array', items: { type: 'string' } },
        perms: { type: 'integer' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Required for reorder.' },
      },
      required: ['slug', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'rooftop_webhook_manage',
    title: 'Manage channel incoming webhooks',
    description: 'Lists, creates, updates, rotates, or deletes incoming webhooks (Discord- & GitHub-compatible) on a server text channel where you have permission. Creating or rotating returns secret url and githubUrl once and requires both servers and send scopes; never paste secret webhook URLs into public chat or git repos.',
    requiredScope: 'servers',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Server slug.' },
        channelId: { type: 'string', description: 'Text channel ID.' },
        action: { type: 'string', enum: ['list', 'create', 'update', 'rotate', 'delete'] },
        webhookId: { type: 'string', description: 'Required for update, rotate, and delete.' },
        name: { type: 'string', description: 'Display name (required for create).' },
        color: { type: 'string', description: '#RRGGBB hex accent color.' },
        enabled: { type: 'boolean', description: 'Pause or resume the webhook (update).' },
        githubSecret: { type: ['string', 'null'], description: 'Optional 8..128-char HMAC secret for /github delivery verification (null clears on update).' },
      },
      required: ['slug', 'channelId', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
]

const TOOL_MAP = new Map<string, McpToolDef>(MCP_TOOLS.map((t) => [t.name, t]))

type RpcMessage = {
  jsonrpc?: unknown
  id?: string | number | null
  method?: unknown
  params?: Record<string, unknown>
}

export interface McpAuthContext {
  account: string
  name: string
  scopes: AgentScope[]
  /** Dispatches an authenticated action through the exact same `/api/agent/*` HTTP handler. */
  dispatch: (method: string, subPath: string, query?: Record<string, string>, body?: Record<string, unknown>) => Promise<{ status: number; body: unknown }>
  /** Consumes 1 unit of the per-account rate limit (returns false when throttled). */
  takeRateSlot: () => boolean
}

export interface McpRequestOptions {
  allowedOrigins?: ReadonlySet<string>
  version: string
  auth: McpAuthContext | null
  /** True when the caller supplied an Authorization header that failed verification (fail-closed 401). */
  authRejected: boolean
  /** Consumes 1 unit of the per-IP anonymous rate limit (only called when auth is null). */
  takeAnonSlot: () => boolean
  obs?: AgentObs
}

const rpcReply = (id: RpcMessage['id'], result: unknown) => ({ jsonrpc: '2.0', id, result })
const rpcError = (id: RpcMessage['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const toolText = (text: string, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) })

function validSlug(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toLowerCase()
  return SLUG_RE.test(s) ? s : null
}

function validSegmentId(raw: unknown): string | null {
  const s = String(raw ?? '').trim()
  if (!s || s.length > 80 || s === '.' || s === '..') return null
  if (/[\/\\?#\u0000-\u001f\u007f]/.test(s)) return null
  return s
}

function strArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? args[key]!.trim() : ''
}

function toolToWire(t: McpToolDef) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: t.annotations,
  }
}

async function runTool(
  tool: McpToolDef,
  args: Record<string, unknown>,
  auth: McpAuthContext | null,
  obs?: AgentObs,
): Promise<ReturnType<typeof toolText>> {
  if (tool.name === 'rooftop_guide') {
    obs?.recordMcpTool(tool.name, 'ok')
    return toolText(PUBLIC_GUIDE_TEXT)
  }

  if (!auth) {
    obs?.recordMcpTool(tool.name, 'unauthorized')
    return toolText(
      JSON.stringify({
        error: 'unauthorized',
        message: `Authentication required for ${tool.name}. Create or pair a revocable Rooftop agent token at ${SETTINGS_URL} (see ${AGENT_DOCS_URL}) and pass it via header: Authorization: Bearer <rta_token>.`,
        docs: AGENT_DOCS_URL,
      }),
      true,
    )
  }

  if (!auth.takeRateSlot()) {
    obs?.recordMcpTool(tool.name, 'error')
    return toolText(JSON.stringify({ error: 'slow', message: 'Rate limit exceeded. Slow down and retry in a minute.' }), true)
  }

  if (tool.requiredScope && !auth.scopes.includes(tool.requiredScope)) {
    obs?.recordMcpTool(tool.name, 'scope_denied')
    return toolText(
      JSON.stringify({
        error: 'scope_required',
        scope: tool.requiredScope,
        grantedScopes: auth.scopes,
        message: `This token lacks the "${tool.requiredScope}" scope. Re-pair or grant "${tool.requiredScope}" at ${SETTINGS_URL}.`,
      }),
      true,
    )
  }

  obs?.recordActor('mcp', auth.account)

  const finish = (res: { status: number; body: unknown }) => {
    const ok = res.status >= 200 && res.status < 300
    obs?.recordMcpTool(tool.name, ok ? 'ok' : res.status === 403 ? 'scope_denied' : 'error')
    return toolText(JSON.stringify(res.body, null, 2), !ok)
  }

  const failInput = (error: string, message: string) => {
    obs?.recordMcpTool(tool.name, 'error')
    return toolText(JSON.stringify({ error, message }), true)
  }

  if (tool.name === 'rooftop_whoami') return finish(await auth.dispatch('GET', '/me'))
  if (tool.name === 'rooftop_unread') return finish(await auth.dispatch('GET', '/unread'))
  if (tool.name === 'rooftop_servers_list') return finish(await auth.dispatch('GET', '/servers'))

  if (tool.name === 'rooftop_thread') {
    const target = strArg(args, 'target')
    if (!target) return failInput('missing_target', 'Provide target (friend, group, or "Server/#channel").')
    const query: Record<string, string> = { with: target }
    if (typeof args.limit === 'number' && Number.isFinite(args.limit)) query.limit = String(Math.floor(args.limit))
    if (typeof args.before === 'number' && Number.isFinite(args.before)) query.before = String(Math.floor(args.before))
    return finish(await auth.dispatch('GET', '/thread', query))
  }

  if (tool.name === 'rooftop_search') {
    const q = strArg(args, 'query')
    if (!q) return failInput('missing_query', 'Provide a non-empty search query.')
    const query: Record<string, string> = { q }
    if (typeof args.limit === 'number' && Number.isFinite(args.limit)) query.limit = String(Math.floor(args.limit))
    return finish(await auth.dispatch('GET', '/search', query))
  }

  if (tool.name === 'rooftop_mark_read') {
    const target = strArg(args, 'target')
    if (!target) return failInput('missing_target', 'Provide target to mark as read.')
    return finish(await auth.dispatch('POST', '/read', undefined, { with: target }))
  }

  if (tool.name === 'rooftop_draft') {
    const target = strArg(args, 'target')
    if (!target) return failInput('missing_target', 'Provide target for draft.')
    const text = typeof args.text === 'string' ? args.text : ''
    const payload: Record<string, unknown> = { to: target, text }
    if (typeof args.reply === 'number') payload.reply = args.reply
    return finish(await auth.dispatch('POST', '/draft', undefined, payload))
  }

  if (tool.name === 'rooftop_upload_file') {
    const target = strArg(args, 'target')
    const name = strArg(args, 'name')
    const dataBase64 = typeof args.dataBase64 === 'string' ? args.dataBase64 : ''
    if (!target) return failInput('missing_target', 'Provide target for file upload.')
    if (!name) return failInput('missing_name', 'Provide a filename with extension.')
    if (!dataBase64.trim()) return failInput('missing_file', 'Provide base64-encoded file bytes.')
    const payload: Record<string, unknown> = { to: target, name, dataBase64 }
    if (typeof args.width === 'number') payload.width = args.width
    if (typeof args.height === 'number') payload.height = args.height
    return finish(await auth.dispatch('POST', '/files', undefined, payload))
  }

  if (tool.name === 'rooftop_send') {
    const target = strArg(args, 'target')
    const text = typeof args.text === 'string' ? args.text : ''
    const files = Array.isArray(args.files) ? args.files.filter((x): x is string => typeof x === 'string') : []
    if (!target) return failInput('missing_target', 'Provide target to send to.')
    if (!text.trim() && !files.length) return failInput('empty', 'Provide message text or at least one uploaded file ID.')
    const payload: Record<string, unknown> = { to: target, text }
    if (files.length) payload.files = files
    if (typeof args.reply === 'number') payload.reply = args.reply
    return finish(await auth.dispatch('POST', '/send', undefined, payload))
  }

  if (tool.name === 'rooftop_server_get') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    return finish(await auth.dispatch('GET', `/servers/${encodeURIComponent(slug)}`))
  }

  if (tool.name === 'rooftop_server_create') {
    const payload: Record<string, unknown> = {}
    for (const k of ['name', 'access', 'about', 'tags', 'site', 'rules', 'afkTimeoutSecs', 'lang', 'categories', 'roles']) {
      if (args[k] !== undefined) payload[k] = args[k]
    }
    return finish(await auth.dispatch('POST', '/servers', undefined, payload))
  }

  if (tool.name === 'rooftop_server_update') {
    if ('remove' in args) {
      obs?.recordMcpTool(tool.name, 'scope_denied')
      return toolText(JSON.stringify({ error: 'agent_cannot_delete_server', message: 'Agents can never delete a Rooftop server.' }), true)
    }
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const payload: Record<string, unknown> = {}
    for (const k of ['name', 'about', 'access', 'tags', 'site', 'rules', 'afkChannelId', 'afkTimeoutSecs', 'rotateInvite']) {
      if (args[k] !== undefined) payload[k] = args[k]
    }
    return finish(await auth.dispatch('PATCH', `/servers/${encodeURIComponent(slug)}`, undefined, payload))
  }

  if (tool.name === 'rooftop_server_media') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const action = strArg(args, 'action')
    if (action === 'set_icon') return finish(await auth.dispatch('PUT', `/servers/${encodeURIComponent(slug)}/icon`, undefined, { dataBase64: args.dataBase64 }))
    if (action === 'clear_icon') return finish(await auth.dispatch('DELETE', `/servers/${encodeURIComponent(slug)}/icon`))
    if (action === 'set_banner') return finish(await auth.dispatch('PUT', `/servers/${encodeURIComponent(slug)}/banner`, undefined, { dataBase64: args.dataBase64 }))
    if (action === 'clear_banner') return finish(await auth.dispatch('DELETE', `/servers/${encodeURIComponent(slug)}/banner`))
    return failInput('bad_action', 'action must be set_icon, clear_icon, set_banner, or clear_banner.')
  }

  if (tool.name === 'rooftop_emoji_manage') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const action = strArg(args, 'action')
    const base = `/servers/${encodeURIComponent(slug)}/emojis`
    if (action === 'list') return finish(await auth.dispatch('GET', base))
    if (action === 'add') return finish(await auth.dispatch('POST', base, undefined, { name: args.name, dataBase64: args.dataBase64 }))
    const id = validSegmentId(args.emojiId)
    if (!id) return failInput('bad_emoji_id', 'Provide a valid emojiId.')
    if (action === 'delete') return finish(await auth.dispatch('DELETE', `${base}/${encodeURIComponent(id)}`))
    return failInput('bad_action', 'action must be list, add, or delete.')
  }

  if (tool.name === 'rooftop_category_manage') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const action = strArg(args, 'action')
    const base = `/servers/${encodeURIComponent(slug)}/categories`
    if (action === 'create') return finish(await auth.dispatch('POST', base, undefined, { name: args.name }))
    if (action === 'reorder') return finish(await auth.dispatch('POST', `${base}/reorder`, undefined, { ids: args.ids }))
    const id = validSegmentId(args.categoryId)
    if (!id) return failInput('bad_category_id', 'Provide a valid categoryId.')
    if (action === 'rename') return finish(await auth.dispatch('PATCH', `${base}/${encodeURIComponent(id)}`, undefined, { name: args.name }))
    if (action === 'delete') return finish(await auth.dispatch('DELETE', `${base}/${encodeURIComponent(id)}`))
    return failInput('bad_action', 'action must be create, rename, reorder, or delete.')
  }

  if (tool.name === 'rooftop_channel_manage') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const action = strArg(args, 'action')
    const base = `/servers/${encodeURIComponent(slug)}/channels`
    if (action === 'create') {
      const payload: Record<string, unknown> = {}
      for (const k of ['name', 'kind', 'categoryId', 'topic', 'readonly', 'access', 'bitrate', 'muteOnJoin', 'tags', 'afk']) {
        if (args[k] !== undefined) payload[k] = args[k]
      }
      return finish(await auth.dispatch('POST', base, undefined, payload))
    }
    if (action === 'reorder') {
      return finish(await auth.dispatch('POST', `${base}/reorder`, undefined, { kind: args.kind, ids: args.ids }))
    }
    const id = validSegmentId(args.channelId)
    if (!id) return failInput('bad_channel_id', 'Provide a valid channelId.')
    if (action === 'update') {
      const payload: Record<string, unknown> = {}
      for (const k of ['name', 'categoryId', 'topic', 'readonly', 'access', 'bitrate', 'muteOnJoin', 'tags', 'stylePolicy']) {
        if (args[k] !== undefined) payload[k] = args[k]
      }
      return finish(await auth.dispatch('PATCH', `${base}/${encodeURIComponent(id)}`, undefined, payload))
    }
    if (action === 'delete') return finish(await auth.dispatch('DELETE', `${base}/${encodeURIComponent(id)}`))
    return failInput('bad_action', 'action must be create, update, reorder, or delete.')
  }

  if (tool.name === 'rooftop_role_manage') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const action = strArg(args, 'action')
    const base = `/servers/${encodeURIComponent(slug)}/roles`
    if (action === 'create') {
      const payload: Record<string, unknown> = {}
      for (const k of ['name', 'color', 'badge', 'hoist', 'permissions', 'perms']) {
        if (args[k] !== undefined) payload[k] = args[k]
      }
      return finish(await auth.dispatch('POST', base, undefined, payload))
    }
    if (action === 'reorder') return finish(await auth.dispatch('POST', `${base}/reorder`, undefined, { ids: args.ids }))
    const id = validSegmentId(args.roleId)
    if (!id) return failInput('bad_role_id', 'Provide a valid roleId.')
    if (action === 'update') {
      const payload: Record<string, unknown> = {}
      for (const k of ['name', 'color', 'badge', 'hoist', 'permissions', 'perms']) {
        if (args[k] !== undefined) payload[k] = args[k]
      }
      return finish(await auth.dispatch('PATCH', `${base}/${encodeURIComponent(id)}`, undefined, payload))
    }
    if (action === 'delete') return finish(await auth.dispatch('DELETE', `${base}/${encodeURIComponent(id)}`))
    return failInput('bad_action', 'action must be create, update, reorder, or delete.')
  }

  if (tool.name === 'rooftop_webhook_manage') {
    const slug = validSlug(args.slug)
    if (!slug) return failInput('bad_slug', 'Provide a valid server slug.')
    const channelId = validSegmentId(args.channelId)
    if (!channelId) return failInput('bad_channel_id', 'Provide a valid channelId.')
    const action = strArg(args, 'action')
    const base = `/servers/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/webhooks`
    if (action === 'list') return finish(await auth.dispatch('GET', base))
    if (action === 'create') {
      const payload: Record<string, unknown> = {}
      for (const k of ['name', 'color', 'githubSecret']) {
        if (args[k] !== undefined) payload[k] = args[k]
      }
      return finish(await auth.dispatch('POST', base, undefined, payload))
    }
    const hookId = validSegmentId(args.webhookId)
    if (!hookId) return failInput('bad_webhook_id', 'Provide a valid webhookId.')
    if (action === 'update') {
      const payload: Record<string, unknown> = {}
      for (const k of ['name', 'color', 'enabled', 'githubSecret']) {
        if (args[k] !== undefined) payload[k] = args[k]
      }
      return finish(await auth.dispatch('PATCH', `${base}/${encodeURIComponent(hookId)}`, undefined, payload))
    }
    if (action === 'rotate') return finish(await auth.dispatch('POST', `${base}/${encodeURIComponent(hookId)}/rotate`, undefined, {}))
    if (action === 'delete') return finish(await auth.dispatch('DELETE', `${base}/${encodeURIComponent(hookId)}`))
    return failInput('bad_action', 'action must be list, create, update, rotate, or delete.')
  }

  return failInput('unknown_tool', `Unknown tool: ${tool.name}`)
}

async function handleRpcMessage(msg: RpcMessage, opts: McpRequestOptions): Promise<object | null> {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg?.id, -32600, 'Invalid JSON-RPC 2.0 request')
  }
  // Notifications carry no id and receive no JSON-RPC response body.
  if (msg.id === undefined) return null

  if (msg.method === 'initialize') {
    if (!opts.auth && !opts.takeAnonSlot()) {
      return rpcError(msg.id, -32029, 'Rate limit exceeded')
    }
    const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : ''
    const clientInfo = msg.params?.clientInfo as { name?: unknown } | undefined
    if (clientInfo && typeof clientInfo.name === 'string' && clientInfo.name.trim()) {
      opts.obs?.recordMcpClient(clientInfo.name, opts.auth ? 'auth' : 'anon')
    } else {
      opts.obs?.recordMcpClient('unnamed', opts.auth ? 'auth' : 'anon')
    }
    if (opts.auth) opts.obs?.recordActor('mcp', opts.auth.account)
    return rpcReply(msg.id, {
      protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: {
        name: 'rooftop',
        title: 'Rooftop · Voice, Chat & Servers',
        version: opts.version,
        websiteUrl: AI_PAGE_URL,
      },
      instructions: opts.auth
        ? `Connected to Rooftop as ${opts.auth.name} with scopes [${opts.auth.scopes.join(', ')}]. Prefer rooftop_draft when the user wants to review before sending. Always confirm recipient and text before calling rooftop_send, and confirm before deleting existing channels/roles or rotating invites. Servers created via rooftop_server_create default to private. Agents can never delete a server.`
        : `Rooftop MCP server (not yet authenticated). Call rooftop_guide or read ${AGENT_DOCS_URL} to pair a revocable token, then configure this MCP server with header: Authorization: Bearer <rta_token>.`,
    })
  }

  if (msg.method === 'ping') return rpcReply(msg.id, {})

  if (msg.method === 'tools/list') {
    // When authenticated, only advertise tools allowed by the token's granted scopes (defense-in-depth).
    const visible = opts.auth
      ? MCP_TOOLS.filter((t) => t.requiredScope === null || opts.auth!.scopes.includes(t.requiredScope))
      : MCP_TOOLS
    return rpcReply(msg.id, { tools: visible.map(toolToWire) })
  }

  if (msg.method === 'tools/call') {
    if (!opts.auth && !opts.takeAnonSlot()) {
      return rpcError(msg.id, -32029, 'Rate limit exceeded')
    }
    const rawName = typeof msg.params?.name === 'string' ? msg.params.name.trim() : ''
    const tool = TOOL_MAP.get(rawName)
    if (!tool) {
      opts.obs?.recordMcpTool('unknown', 'error')
      return rpcError(msg.id, -32602, `Unknown tool: ${rawName || '(empty)'}`)
    }
    const rawArgs = msg.params?.arguments
    if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
      opts.obs?.recordMcpTool(tool.name, 'error')
      return rpcError(msg.id, -32602, 'Tool arguments must be a JSON object')
    }
    const result = await runTool(tool, (rawArgs as Record<string, unknown>) ?? {}, opts.auth, opts.obs)
    return rpcReply(msg.id, result)
  }

  if (msg.method === 'resources/list') return rpcReply(msg.id, { resources: [] })
  if (msg.method === 'prompts/list') return rpcReply(msg.id, { prompts: [] })
  return rpcError(msg.id, -32601, `Method not found: ${msg.method}`)
}

export async function handleAgentMcp(request: Request, url: URL, opts: McpRequestOptions): Promise<Response> {
  const baseHeaders: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Link: `<${AGENT_DOCS_URL}>; rel="describedby"`,
  }

  // 1. Origin validation (MCP Streamable HTTP DNS-rebinding & CSRF protection)
  const origin = request.headers.get('origin')
  if (origin) {
    const allowed = opts.allowedOrigins?.has(origin) ?? false
    if (!allowed) {
      return Response.json(
        { error: 'forbidden_origin', message: 'Cross-origin browser requests to MCP are blocked.' },
        { status: 403, headers: baseHeaders },
      )
    }
  }

  // 2. Reject secrets passed in query strings
  if (url.searchParams.has('token') || url.searchParams.has('access_token') || url.searchParams.has('api_key')) {
    return Response.json(
      { error: 'token_in_query_forbidden', message: 'Pass agent tokens strictly in the Authorization: Bearer header, never in URLs.' },
      { status: 400, headers: baseHeaders },
    )
  }

  // 3. Stateless Streamable HTTP: POST only (zero long-lived SSE sessions)
  if (request.method !== 'POST') {
    return new Response('POST JSON-RPC 2.0 to this stateless MCP endpoint.', {
      status: 405,
      headers: { ...baseHeaders, Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  // 4. Fail-closed auth: invalid/revoked Bearer token MUST return 401 (never fall back to anonymous)
  if (opts.authRejected) {
    return Response.json(
      { error: 'unauthorized', docs: AGENT_DOCS_URL },
      { status: 401, headers: { ...baseHeaders, 'WWW-Authenticate': 'Bearer realm="rooftop"' } },
    )
  }

  // 5. Tight per-IP rate limit on unauthenticated discovery calls
  if (!opts.auth && !opts.takeAnonSlot()) {
    return Response.json({ error: 'slow', docs: AGENT_DOCS_URL }, { status: 429, headers: baseHeaders })
  }

  // 6. Content-Type check when supplied
  const ct = request.headers.get('content-type')
  if (ct && !ct.toLowerCase().includes('application/json')) {
    return Response.json(rpcError(null, -32600, 'Content-Type must be application/json'), { status: 415, headers: baseHeaders })
  }

  // 7. Streaming cap (strict 64 KiB for anonymous discovery, 6 MiB for authenticated calls with base64 media)
  const bodyRead = await readBoundedBytes(request, opts.auth ? MAX_MCP_BODY_AUTH : MAX_MCP_BODY_ANON)
  if (!bodyRead.ok) {
    return Response.json(rpcError(null, -32600, bodyRead.error === 'bad_body' ? 'bad_json' : bodyRead.error), { status: bodyRead.status, headers: baseHeaders })
  }

  let parsed: RpcMessage | RpcMessage[]
  try {
    parsed = JSON.parse(new TextDecoder().decode(bodyRead.bytes)) as RpcMessage | RpcMessage[]
  } catch {
    return Response.json(rpcError(null, -32700, 'Parse error: invalid JSON'), { status: 400, headers: baseHeaders })
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return Response.json(rpcError(null, -32600, 'Empty JSON-RPC batch'), { status: 400, headers: baseHeaders })
    }
    if (parsed.length > MAX_MCP_BATCH) {
      return Response.json(rpcError(null, -32600, `Batch too large (max ${MAX_MCP_BATCH})`), { status: 400, headers: baseHeaders })
    }
    const replies: object[] = []
    for (const item of parsed) {
      const r = await handleRpcMessage(item, opts)
      if (r) replies.push(r)
    }
    if (!replies.length) return new Response(null, { status: 202, headers: baseHeaders })
    return Response.json(replies, { status: 200, headers: baseHeaders })
  }

  const single = await handleRpcMessage(parsed, opts)
  if (!single) return new Response(null, { status: 202, headers: baseHeaders })
  return Response.json(single, { status: 200, headers: baseHeaders })
}
