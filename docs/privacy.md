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
| **First-party product counters (`POST /api/telemetry`)** | **Disabled** on standalone self-hosted servers (`isStandaloneServer()` skips client sends); local server counters stay in `/data` and can be turned off with `ROOFTOP_METRICS_MODE=off` | Allowlisted aggregate events only (microphone device/switch health, onboarding choices, invite-link opens) stored on `rooftop.gg` without message content or third-party SDKs |

## First-Party Product Counters (`POST /api/telemetry`)

On managed `rooftop.gg`, clients send a small allowlisted set of first-party reliability and UX counters to `POST /api/telemetry` on the connected `rooftop.gg` front server (for example: microphone device open/switch outcomes, onboarding flow choices, and invite-link opens).

- **Self-hosted servers:** client-side `POST /api/telemetry` calls are skipped when connected to a standalone self-hosted server, and server-side local aggregate counters in `/data/usage.db` can be disabled completely with `ROOFTOP_METRICS_MODE=off`.
- **No third-party trackers:** events never go to Google Analytics, Mixpanel, PostHog, or any external analytics SDK; `rooftop.gg/app/` enforces `script-src 'self' 'wasm-unsafe-eval'`.
- **Strict allowlist:** `server/host/front/telemetry.ts` rejects unknown event names and stores only coarse aggregate counts (no message text, no room names, no email addresses).

## What Diagnostics Strip Before Storage

When a client reports a crash or call error to `POST /api/report`, the server scrubs:
- URL query strings and hash fragments (including `#owner=` and invite keys)
- Email addresses, IP addresses, bearer/JWT tokens, and `key=value` secrets
- Local filesystem home paths (Windows, macOS, and Linux)

Installation deduplication uses a salted HMAC over a pseudonymous installation ID and a rotating 14-day network hash. Raw IPs are not retained in incident summaries.

## When You Delete Your Account

On managed `rooftop.gg`, the window that deletes your account asks why, and answering is optional. An answer is kept with the other feedback for at most 180 days, without your name, email address, account or device. If you leave it empty, one single email may ask you once, just after the deletion; your address is not kept for it. Self-hosted servers ask nothing and send nothing.

## Optional Operator Alerts

Self-hosted operators who want server alert webhooks can explicitly set `ZENHOOK_URL` (and optional channel overrides) in `.env`. When unset (the default), no webhook traffic leaves the server.

## Encryption & Security

- Voice, video, and screen sharing use always-on post-quantum E2EE (OpenMLS X-Wing + SFrame).
- Direct messages, groups, and private channels support opt-in E2EE; standard server text channels are server-stored for history and search.
- Full cryptographic specification and threat model: [docs/cryptography.md](cryptography.md).
- Vulnerability reporting: [.github/SECURITY.md](../.github/SECURITY.md).
