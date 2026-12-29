# Privacy & Telemetry Boundary

Rooftop collects **zero third-party analytics** inside its clients and makes **zero outbound calls** from self-hosted servers.

## Self-Hosted Servers vs Managed `rooftop.gg`

| Surface | Self-Hosted Container | Managed `rooftop.gg` |
| --- | --- | --- |
| **Desktop, Mobile & Web clients** | Zero third-party analytics SDKs; no Android `AD_ID` | Zero third-party analytics SDKs; no Android `AD_ID` |
| **Outbound calls to `rooftop.gg`** | **None** (server and embedded web app stay on your host) | Official builds check `dl.rooftop.gg` for updates and release notes |
| **Voice, video & screen sharing** | OpenMLS X-Wing + SFrame E2EE via your built-in LiveKit | OpenMLS X-Wing + SFrame E2EE via `rooftop.gg` regional relays |
| **Chat, files & accounts** | Stored locally in `/data` (SQLite + disk) on your host | Stored on `rooftop.gg` servers (opt-in E2EE for DMs, groups, private channels) |
| **Crash & audio diagnostics** | Sent only to your own server's `POST /api/report` | Scrubbed crash/audio reports sent to `rooftop.gg` for stability fixes |
| **Local aggregate counters** | Stored only in `/data`; disable with `ROOFTOP_METRICS_MODE=off` | Server-side aggregate counts (no message content or PII) |

## What Diagnostics Strip Before Storage

When a client reports a crash or call error to `POST /api/report`, the server scrubs:
- URL query strings and hash fragments (including `#owner=` and invite keys)
- Email addresses, IP addresses, bearer/JWT tokens, and `key=value` secrets
- Local filesystem home paths (Windows, macOS, and Linux)

Installation deduplication uses a salted HMAC over a pseudonymous installation ID and a rotating 14-day network hash. Raw IPs are not retained in incident summaries.

## Optional Operator Alerts

Self-hosted operators who want server alert webhooks can explicitly set `ZENHOOK_URL` (and optional channel overrides) in `.env`. When unset (the default), no webhook traffic leaves the server.

## Encryption & Security

- Voice, video, and screen sharing use always-on post-quantum E2EE (OpenMLS X-Wing + SFrame).
- Direct messages, groups, and private channels support opt-in E2EE; standard server text channels are server-stored for history and search.
- Full cryptographic specification and threat model: [docs/cryptography.md](cryptography.md).
- Vulnerability reporting: [.github/SECURITY.md](../.github/SECURITY.md).
