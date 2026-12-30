---
name: rooftop
description: Read, search, draft, and send Rooftop DMs, groups, and server text channels, and list, inspect, or create Rooftop servers using the user's revocable AI agent token via the rooftop CLI.
---

# Rooftop Agent CLI

Use `rooftop` to interact with Rooftop DMs, groups, server text channels, and server creation through a scoped, revocable personal agent token created in **Rooftop -> Settings -> AI Agent**.

For full server configuration (editing settings, categories, channels, and roles), use the HTTP API documented at `https://rooftop.gg/agent/SKILL.md`.

## Setup

1. Run browser pairing (zero secret in chat or clipboard; add `servers` only when needed):
   ```bash
   rooftop login --name "My Agent" --scopes read,draft,send
   ```
   To also create servers:
   ```bash
   rooftop login --name "My Agent" --scopes read,draft,send,servers
   ```
2. Open the printed `https://rooftop.gg/app/settings/agent?pair=RT-XXXX` link in Rooftop, review the permissions, and click **Approve**.
3. The token is saved directly to `~/.config/rooftop-cli/token` (mode 600) without ever entering chat. (Headless fallback: `printf '%s\n' "$TOKEN" | rooftop login --stdin`.)

## Targets

`<target>` accepts a friend's name or id, a group name or id (`g:...`), or a server text channel (`"Server/#channel"`, `"#channel"` when unique, or canonical `"c:<slug>:<channelId>"`).

## Commands

- `rooftop whoami [--json]`: show account name, device id, and scopes
- `rooftop chats [--json]`: list friends, groups, and readable server text channels with unread counts
- `rooftop unread [--json]`: read all unread DM, group, and server text channel messages
- `rooftop thread "<target>" [--max 30] [--before ID] [--json]`: read a DM, group, or server text channel
- `rooftop search "<query>" [--max 20] [--json]`: search across all DMs, groups, and readable server text channels
- `rooftop draft "<target>" "<text>" [--reply ID]`: pre-fill a live draft directly inside the user's open Rooftop composer (nothing sent until the user presses Enter)
- `rooftop send "<target>" "[text]" [--file PATH]... [--reply ID] --dry`: preview message + attachments and print confirmation code
- `rooftop send "<target>" "[text]" [--file PATH]... [--reply ID] --confirm <CODE>`: upload files and send only after explicit user approval of the dry run
- `rooftop read "<target>"`: mark conversation or server text channel as read
- `rooftop servers [--json]`: list servers you own or belong to
- `rooftop server <slug> [--json]`: inspect a server's categories, channels, roles, and invite link
- `rooftop server create "<name>" [--access private|public] [--about "..."] [--tags a,b] [--json]`: create a new Rooftop server (private by default; requires `servers` scope)

## Rules

- Prefer `rooftop draft` when the user wants to review and hit Enter inside Rooftop.
- Never call `rooftop send --confirm` without first showing the user the exact `--dry` output and getting their explicit go.
- Never print or echo `rta_...` tokens in chat or logs.
- Revoke the agent anytime in **Rooftop -> Settings -> AI Agent** (one click invalidates access immediately).
