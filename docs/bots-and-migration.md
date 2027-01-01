# Rooftop Bots, Developer API & Discord Migration Guide

This document states **exactly what bot and developer integrations Rooftop supports today** and **what is not yet shipped** for teams migrating verified bots from Discord.

Like [cryptography.md](cryptography.md), every core protocol and server claim below maps directly to source code in this repository, while hosted edge proxy routes on `rooftop.gg` are explicitly labeled as managed cloud endpoints.

---

## Executive Summary

- **Ready to migrate today (`[Shipped]`):**
  - Notification, CI/CD, GitHub, monitoring, and status-card bots using **Discord-compatible incoming webhooks** (including live-editable `PATCH` status and workflow cards).
  - Server provisioning, channel/role/emoji automation, and human-authorized messaging bots using the **Scoped Agent REST API** or **Streamable HTTP MCP** (`/api/agent/mcp` on `rooftop-server`, or `https://rooftop.gg/mcp` on the managed cloud proxy).
- **Not yet ready for drop-in migration (`[Not yet shipped]`):**
  - Multi-server verified **OAuth2 Bot Accounts** installed by third-party server owners with a dedicated bot identity.
  - Real-time **Gateway WebSocket** event streams / Intents or outbound **HTTP Interaction webhooks**.
  - **Slash commands**, interactive buttons, select menus, modals, and **Voice Bots** (voice rooms use post-quantum OpenMLS X-Wing + LiveKit SFrame E2EE on MLS-capable servers).

---

## 1. Discord to Rooftop Feature Parity Matrix

| Discord Concept | Rooftop Equivalent Today | Status | Technical Notes |
| --- | --- | --- | --- |
| Incoming Webhooks (`POST /webhooks/:id/:token`) | `POST /api/webhooks/:id/:token` | `[Shipped]` | Discord-compatible JSON (`username`, `content`, `embeds[]`), `?wait=true`, `PATCH`/`DELETE` message editing, plus native GitHub & live workflow cards. |
| GitHub Webhooks (`/github`) | `POST /api/webhooks/:id/:token/github` | `[Shipped]` | Native `X-GitHub-Event` formatter (`ping`, `release`, `push`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `issue_comment`, `workflow_run`, `issues`, `deployment_status`) + constant-time `X-Hub-Signature-256`. |
| REST API (send/read/search messages) | `https://new.rooftop.gg/api/agent/*` | `[Shipped]` | Scoped personal agent tokens (`rta_`) exchanged for 5-min ES256 passes; supports DMs, groups, and readable/writable server text channels. |
| Server / Channel / Role / Emoji Management | `/api/agent/servers/*` (`read` for reads, `servers` for mutations) | `[Shipped]` | Inspect via `GET /servers` & `GET /servers/:slug`; create/update/delete + reorder categories, text/voice channels, roles (12 permission names), icon/banner/emojis, and atomic 1-shot declarative server creation (server deletion is blocked by design). |
| Remote MCP (AI agents & dev tools) | `POST /api/agent/mcp` (managed proxy: `POST https://rooftop.gg/mcp`) | `[Shipped]` | Streamable HTTP JSON-RPC 2.0 with 18 scope-filtered tools (including `rooftop_upload_file`); managed `rooftop.gg/mcp` auto-mints ES256 passes from `Authorization: Bearer <rta_token>`. |
| Bot Accounts & OAuth2 App Install | User-scoped `rta_` agent tokens only | `[Not yet shipped]` | Tokens act under the authorizing user's account and permissions; dedicated multi-server bot app identities and OAuth2 install flows are planned. |
| Gateway WebSocket / Intents | HTTP polling (`/api/agent/unread`, `/thread`) | `[Not yet shipped]` | No public bot event Gateway or outbound HTTP Interaction callbacks yet. |
| Slash Commands, Buttons, Modals | Webhook HTTPS link buttons & live `PATCH` cards | `[Not yet shipped]` | No slash-command registry or interactive component callbacks yet. |
| File Uploads / Embed Images from Bots | `POST /api/agent/files` (`send` scope) + server media (`servers` scope) | `[Partial]` | Agents can upload & attach PDFs, images, videos, and documents to DMs, groups, and server channels (with full antivirus + `PERM.ATTACH_FILES` checks); incoming webhooks strip external image/avatar URLs by design (anti-IP-leak). |
| Voice Bots (music / TTS / STT) | None (E2EE voice by design) | `[Not yet shipped]` | All voice/video/screen rooms use always-on post-quantum OpenMLS X-Wing + SFrame E2EE, so server-side bots cannot listen to calls. |
| Bots in E2EE Private Channels & E2EE DMs | Writes, drafts & webhooks rejected by design | `[By design]` | Opt-in Encrypted Private Channels (`closed: true, encrypted: true`) reject webhooks and plaintext agent writes (`400 encrypted_channel`), and opt-in E2EE DMs / Group DMs reject plaintext agent `/send` and `/draft` calls (`400 e2ee_required`); reads return empty `text` with zero plaintext exposed. |

---

## 2. Incoming Webhooks (`[Shipped]`)

Incoming webhooks run on each server's origin (`https://<server-slug>.rooftop.gg`) and accept **Discord-compatible JSON payloads** so existing notification and status bots can migrate with minimal changes (`shared/webhooks.ts`, `server/place/webhooks.ts`, `server/place/answers/webhooks.ts`).

### Routes

| Method & Path | Purpose | Response |
| --- | --- | --- |
| `GET /api/webhooks/:id/:token` | Inspect webhook metadata | `200 { id, name, channel, enabled }` |
| `POST /api/webhooks/:id/:token` | Post a message (`?wait=true` returns message metadata; `?quiet=true` or `"quiet": true` suppresses notifications) | `204` (or `200 { id, channel, at }` with `?wait=true`) |
| `PATCH /api/webhooks/:id/:token/messages/:msgId` | Edit an existing message from this webhook without re-notifying | `200 { id, channel, at, edited }` |
| `DELETE /api/webhooks/:id/:token/messages/:msgId` | Delete an existing message from this webhook | `204` |
| `POST /api/webhooks/:id/:token/github` | Native GitHub webhook endpoint with optional HMAC-SHA256 verification (`X-Hub-Signature-256`, secret encrypted with AES-256-GCM at rest) | `204` (or `200` on posted events with `?wait=true`; ignored/skipped events always return `204`) |

### Payload Fields & Hard Limits

- **Header**: `Content-Type: application/json` required.
- **Body & structure**: max **32 KB** (`32768` bytes) for standard webhooks and **1 MB** (`1048576` bytes) for `/github`, JSON nesting depth <= **16**, prototype-pollution keys stripped.
- **Webhook quotas**: max **10** webhooks per channel, **30** per server. IDs match `wh_<12-32 base64url>`; 256-bit tokens are stored strictly as SHA-256 digests.
- **Message fields**:
  - `username`: optional display name override (<= **48** chars).
  - `content` (or `text`): plain/formatted message body (<= **2000** chars).
  - `quiet`: optional boolean (`true` posts silently without ringing room notifications).
  - `embeds`: up to **4** embed cards (<= **6000** total characters across all embeds):
    - `title` (<= **160**), `description` or `message` (<= **1200**), `footer` (string or `{ text }`, <= **120**), `timestamp` (ISO-8601).
    - `url` or `linkUrl` (<= **1024**, strict public `https://` allowlist only).
    - `color` (24-bit integer or `#RRGGBB`) or `level` (`info` | `success` | `warning` | `error`).
    - `icon`: optional built-in Rooftop Blade icon name from the 15-icon curated allowlist (`rocket`, `server`, `package`, `terminal`, `globe`, `bar-chart`, `shield`, `sparkles`, `download`, `gamepad-2`, `zap`, `bot`, `bell`, `info`, `flag`).
    - `fields`: up to **10** fields (`name` <= **80**, `value` <= **300**; accepts Discord `[{ name, value, inline }]` arrays or flat `{ key: value }` objects).
    - `workflow`: optional live pipeline card `{ state: "running" | "passed" | "failed" | "cancelled", steps: [{ name, state: "pending" | "running" | "done" | "failed" | "skipped", seconds?, info? }], error? }` (<= **12** steps, step `name` <= **40**, `info` <= **80**, `error` <= **1200**).

### Rate Limits & Security Guardrails

- **Rate limits**: **8 requests / 5 s** burst per webhook, **30 requests / 60 s** sustained per webhook, and **60 requests / 60 s** per IP (`429` with `Retry-After` and `X-RateLimit-Remaining: 0`), plus a **20 failed auth attempts / 5 min** IP lockout (`429` with `Retry-After`).
- **Privacy & safety differences from Discord**:
  - **External avatar and embed image URLs are stripped** (use curated `icon` and `color` instead) so webhooks never leak member IPs to third-party hosts.
  - **Link URLs** must be public `https://` hostnames (no `http:`, `javascript:`, `data:`, userinfo, `localhost`, `.local`, `.internal`, IPv6, or private IPv4 literals).
  - **Mass mentions are neutralized**: `@everyone`, `@here`, `@all`, `@channel`, `@tous`, and `@ici` never ping a room.
  - **ANSI escapes, control characters, and Unicode bidi-spoofing overrides** are stripped automatically.
  - **Encrypted Private Channels** (`closed: true, encrypted: true`) reject incoming webhooks.

### Example: Post a Discord-Compatible Embed & Update It In Place

```bash
WEBHOOK_URL="https://my-server.rooftop.gg/api/webhooks/wh_EXAMPLE123456/YOUR_SECRET_TOKEN"

# 1. Post an embed and capture its message id (?wait=true)
MSG_ID=$(curl -fsS -X POST "${WEBHOOK_URL}?wait=true" \
  -H 'Content-Type: application/json' \
  -d '{
    "username": "Release Bot",
    "embeds": [{
      "title": "Build v2.4.0",
      "description": "Deploying to EU cluster...",
      "url": "https://status.example.com/builds/240",
      "color": 6004986,
      "icon": "rocket",
      "fields": [
        { "name": "Environment", "value": "Production", "inline": true },
        { "name": "Commit", "value": "a1b2c3d", "inline": true }
      ],
      "workflow": {
        "state": "running",
        "steps": [
          { "name": "test", "state": "done", "seconds": 18 },
          { "name": "deploy", "state": "running" }
        ]
      }
    }]
  }' | jq -r '.id')

# 2. Update the same card when finished (edits never re-ping the room)
curl -fsS -X PATCH "${WEBHOOK_URL}/messages/${MSG_ID}" \
  -H 'Content-Type: application/json' \
  -d '{
    "embeds": [{
      "title": "Build v2.4.0",
      "description": "Live in production.",
      "level": "success",
      "icon": "rocket",
      "workflow": {
        "state": "passed",
        "steps": [
          { "name": "test", "state": "done", "seconds": 18 },
          { "name": "deploy", "state": "done", "seconds": 42 }
        ]
      }
    }]
  }'
```

---

## 3. Scoped Agent REST API & Remote MCP (`[Shipped]`)

For two-way messaging or server automation (provisioning categories, channels, roles, settings, icons, banners, and custom emojis), `rooftop-server` exposes both an HTTP REST API and a stateless **Streamable HTTP MCP** endpoint (`server/home/agent.ts`, `server/home/agent-mcp.ts`, `server/place/agent-servers.ts`).

Live specifications on the managed `rooftop.gg` cloud edge (also redirected via `GET /api/agent/docs` on `rooftop-server`):
- Human/LLM docs (managed `rooftop.gg`): `https://rooftop.gg/agent/SKILL.md`
- Machine-readable manifest (managed `rooftop.gg`): `https://rooftop.gg/agent/manifest.json`
- MCP discovery card (managed `rooftop.gg`): `https://rooftop.gg/.well-known/mcp/server-card.json`

### Zero-Secret Pairing & Scopes

1. Start pairing via `POST /account/agents/pair` (on `https://rooftop.gg` or a self-hosted `rooftop-server`) with `{"label":"My Bot","scopes":["read","draft","send","servers"]}` -> returns `{ code, pollToken, verifyUrl, expiresIn: 600 }`.
2. User approves `verifyUrl` in Rooftop; poll `POST /account/agents/pair/poll` with `{"pollToken":"..."}` until `status: "approved"`, which returns the revocable `rta_...` token **once** and deletes the pairing record immediately (manageable/revocable in 1 click at `https://rooftop.gg/app/settings/agent`).
3. Available scopes (5 total):
   - `read`: read DMs, groups, readable server text channels, and inspect server structure (`GET /servers`, `GET /servers/:slug`, `GET /servers/:slug/emojis`).
   - `draft`: pre-fill live drafts in the user's composer bar without sending.
   - `send`: send messages to DMs, groups, and writable server text channels.
   - `servers`: create servers (up to **5/hour** per account), inspect private server invite links, and mutate categories, text/voice channels, roles, settings, media, emojis, and invites. Tokens inherit the user's server permissions and can **never** delete a server (`403 agent_cannot_delete_server`), transfer ownership, or modify the shared public hub.
   - `team`: read player feedback, answer it, keep the work cards and the moderator applications of a server's back office (`/api/admin/feedbacks`, `/api/admin/cards`, `/api/admin/candidates`). Never granted by default, and useless without the `feedback.manage` permission on that server.

### REST API (`https://new.rooftop.gg/api/agent/*`)

Exchange your `rta_` token for a 5-minute ES256 pass (refresh every 4 minutes):

```ts
async function mintPass(agentToken: string): Promise<string> {
  const res = await fetch('https://rooftop.gg/account/token', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${agentToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'my-rooftop-bot/1',
    },
    body: JSON.stringify({ aud: 'new.rooftop.gg' }),
  })
  if (!res.ok) throw new Error(`token_failed_${res.status}`)
  const { token } = (await res.json()) as { token: string }
  return token
}

const pass = await mintPass(process.env.ROOFTOP_AGENT_TOKEN!)
await fetch('https://new.rooftop.gg/api/agent/send', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${pass}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ to: 'My Server/#announcements', text: 'Patch 2.4 is live!' }),
})
```

- **Rate limits**: **60 req/min** per account for REST, **30 req/min** for `/api/agent/files` attachments, **20 req/min** for server media/emoji uploads, **5/hour** for server creation.
- **Messaging routes**: `GET /me` (`read`), `GET /unread` (`read`), `GET /thread?with=&limit=&before=` (`read`), `GET /search?q=&limit=` (`read`), `POST /read` (`read`), `POST /draft` (`draft`), `POST /files?to=&name=` (`send`, raw binary or JSON `{ to, name, dataBase64 }`), `POST /send` (`send`, accepts `text`, optional `files: string[]` up to 10 uploaded file IDs, and optional `reply`). Targets accept a friend name/id, group `g:...`, `Server/#channel`, or canonical `c:<slug>:<channelId>`.
- **Server inspection routes (`read` scope)**: `GET /servers`, `GET /servers/:slug` (returns settings, categories, channels, roles, and emojis; includes private `inviteUrl` only with scope `servers` and invite permission), `GET /servers/:slug/emojis`.
- **Server mutation routes (`servers` scope)**:
  - `POST /servers` (supports atomic 1-shot declarative setup of categories, channels, roles, rules, tags, and AFK channel), `PATCH /servers/:slug` (no `DELETE /servers/:slug`).
  - `PUT / POST / DELETE /servers/:slug/icon` (<= **2 MB**), `PUT / POST / DELETE /servers/:slug/banner` (<= **4 MB**), `POST /servers/:slug/emojis` (<= **512 KB**), `DELETE /servers/:slug/emojis/:emojiId` (all uploads are EXIF-stripped and statically scanned, plus ClamAV-scanned when `ROOFTOP_CLAMD` is configured).
  - `POST`, `PATCH /:id`, `DELETE /:id`, and `POST /reorder` on `/servers/:slug/categories`, `/servers/:slug/channels` (`text` | `voice`), and `/servers/:slug/roles` (13 named permissions: `manage_channels`, `manage_roles`, `create_invite`, `view_mod_log`, `send_messages`, `attach_files`, `pin_messages`, `manage_messages`, `connect_speak`, `stream_video`, `moderate_voice`, `timeout`, `timeout_ban`; read current lists via `GET /servers/:slug`).
  - `GET`, `POST`, `PATCH /:hookId`, `DELETE /:hookId`, and `POST /:hookId/rotate` on `/servers/:slug/channels/:channelId/webhooks` (`POST` create and `POST /rotate` mint write-capable bearer URLs once and require both `servers` and `send` scopes; `GET` never exposes secret tokens).

### Streamable HTTP MCP (`POST /api/agent/mcp` & managed `POST https://rooftop.gg/mcp`)

- **Core server (`rooftop-server`)**: `POST /api/agent/mcp` (Streamable HTTP JSON-RPC 2.0, authenticated with a 5-minute ES256 `Authorization: Bearer <PASS>`).
- **Managed cloud proxy (`rooftop.gg`)**: `POST https://rooftop.gg/mcp` accepts `Authorization: Bearer <rta_token>` directly and auto-mints short-lived ES256 passes for each call.
- **Rate limits**: **120 req/min** per authenticated account (anonymous discovery capped at 30 req/min per IP).
- Dynamically filters `tools/list` to granted scopes across 19 built-in tools: `rooftop_guide`, `rooftop_whoami`, `rooftop_unread`, `rooftop_thread`, `rooftop_search`, `rooftop_mark_read`, `rooftop_draft`, `rooftop_upload_file`, `rooftop_send`, `rooftop_servers_list`, `rooftop_server_get`, `rooftop_server_create`, `rooftop_server_update`, `rooftop_server_media`, `rooftop_emoji_manage`, `rooftop_category_manage`, `rooftop_channel_manage`, `rooftop_role_manage`, and `rooftop_webhook_manage`.

---

## 4. Current Gaps for Verified Discord Bots (`[Not yet shipped]`)

If you maintain verified multi-server Discord bots (for example via `discord.js` or `discord.py`), check these six current limitations before planning a migration:

1. **No dedicated OAuth2 Bot Accounts yet**: `rta_` tokens act as the paired user account rather than a separate installable bot identity that third-party server owners add via an OAuth2 invite link.
2. **No real-time Bot Gateway WebSocket or HTTP Interactions**: there is no persistent Gateway with Intents or outbound signed interaction webhooks yet. Two-way bots today must poll `GET /api/agent/unread` or `GET /api/agent/thread`.
3. **No Slash Commands, Buttons, Select Menus, or Modals**: webhook cards support clickable public `https://` links and live-editable `workflow` steps, not interactive callback components.
4. **External embed image URLs on webhooks**: incoming webhooks strip external image/avatar URLs by design to prevent IP leaks (authenticated agents can upload & attach PDFs, images, videos, and documents via `POST /api/agent/files` + `/api/agent/send`).
5. **No Voice Bot SDK**: all voice, video, and screen-share rooms use always-on post-quantum E2EE (OpenMLS RFC 9420 + X-Wing ML-KEM-768 + X25519 + LiveKit SFrame), so server-side audio bots cannot listen to or stream into calls.
6. **E2EE Private Channels exclude bots by design**: opt-in Encrypted Private Channels (`closed: true, encrypted: true`) strictly reject incoming webhooks and plaintext bot writes (`400 encrypted_channel`; reads expose no plaintext).

### Practical Migration Readiness

| Bot Archetype | Can Migrate Today? | Recommended Path |
| --- | --- | --- |
| Release / CI / GitHub / monitoring / status feeds | **Yes** | Incoming Webhooks (`POST` + `?wait=true` + `PATCH` live cards or `/github`) |
| Server template / onboarding / role & channel setup tools | **Yes** | `/api/agent/servers` (`read` + `servers` scopes) or Streamable HTTP MCP |
| AI assistants & scheduled digest / search helpers | **Yes** | Streamable HTTP MCP (`https://rooftop.gg/mcp`) or `/api/agent/*` |
| Interactive slash-command, economy, ticketing, or moderation bots across many guilds | **Wait for Bot API v2** | Needs OAuth2 bot accounts, Gateway/Interactions, and interactive components |
| Voice / music / recording bots | **Not planned server-side** | Incompatible with always-on E2EE voice; see built-in Watch Together & Radio |

---

## 5. Open-Core Architecture, Self-Hosting & Feedback

- **Open-core licensing** (see [LICENSE](../LICENSE)):
  - Clients, shared wire protocol (`shared/protocol/`), tools, and docs: **Apache-2.0** ([LICENSES/Apache-2.0.txt](../LICENSES/Apache-2.0.txt)).
  - Server and edge workers: **AGPL-3.0-only** ([LICENSES/AGPL-3.0-only.txt](../LICENSES/AGPL-3.0-only.txt)), self-hostable with embedded SQLite and zero mandatory external SaaS.
- **Co-designing Bot API v2**: if your studio is migrating verified Discord bots and wants dedicated bot accounts, Gateway events, or slash commands prioritized around real production workloads, reach out at `hello@solarbeam.studio` or open an issue describing the exact events and permissions your bots require.
