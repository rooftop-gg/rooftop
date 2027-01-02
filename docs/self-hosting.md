# Self-Hosting Rooftop

One self-contained binary runs the whole stack: real-time chat, E2EE voice and up to 4K 120 fps screen sharing (embedded LiveKit SFU), local accounts, the embedded web client, and owner controls right inside **Server settings**.

A standalone self-hosted server makes **zero calls** to `rooftop.gg` or external analytics/alerting services and requires **no Cloudflare account, SMTP server, or external SaaS**.

## Requirements & Sizing

- **VPS / Server**: Linux `x86_64` (`amd64`) or `arm64`.
  - **Voice + chat (small squad, up to ~20 users)**: **1 vCPU / 1 GB RAM / 10 GB disk**.
  - **Voice + chat (50+ concurrent voice users)**: **2 vCPU / 2 GB RAM**.
  - **High-bitrate screen sharing (1080p60 to 4K 120 fps)**: each screen share uses simulcast (`shared/screen-quality.json`: up to ~12.5 Mbps uplink at 1080p60, ~16.5 Mbps at 1440p60 or ~28.5 Mbps at 4K 120 fps, plus up to 8 / 12 / 24 Mbps server egress per viewer watching the top layer). Plan server bandwidth and monthly transfer quotas accordingly when several people watch 1440p60 or 4K streams at once.
- **Domain name**: an `A` (and optional `AAAA`) DNS record pointing to your server (for example `chat.example.com`).
- **Open firewall ports**:
  - `80/tcp` and `443/tcp` (HTTPS + Let's Encrypt via Caddy)
  - `7881/tcp` (WebRTC TCP fallback)
  - `7882/udp` (WebRTC voice and video)

> **NAT / restricted-firewall note**: Rooftop's bundled LiveKit stack supports direct `7882/udp` and `7881/tcp` fallback. It does not bundle a TURN-over-443/TLS relay, so networks that block both UDP and port `7881/tcp` need an external TURN server or a different network.

## Quick Start

### Option A: Manual Docker Compose

Recommended if you want full visibility before running anything (optionally set `ROOFTOP_VERSION=<tag>` from `https://github.com/rooftop-gg/rooftop/releases` in `.env` to pin upgrades):

```bash
mkdir -p rooftop && cd rooftop
curl -fsSLO "https://raw.githubusercontent.com/rooftop-gg/rooftop/main/deploy/docker-compose.yml"
curl -fsSLO "https://raw.githubusercontent.com/rooftop-gg/rooftop/main/deploy/Caddyfile"
printf 'ROOFTOP_DOMAIN=chat.example.com\n' > .env
chmod 600 .env
docker compose up -d && docker compose logs -f rooftop
```

### Option B: VPS Installer (inspect first or one command)

Point an `A` DNS record for your domain to your Linux VPS. You can download and inspect [`deploy/install-server.sh`](../deploy/install-server.sh) first:

```bash
curl -fsSL https://rooftop.gg/up -o install-server.sh
less install-server.sh
sh install-server.sh chat.example.com
```

Or run it directly:

```bash
curl -fsSL https://rooftop.gg/up | sh -s chat.example.com
```

**What the installer modifies on your host:**
- Installs Docker via `get.docker.com` only if `docker` is missing.
- Writes `docker-compose.yml`, `Caddyfile`, and a `0600` `.env` file in `~/rooftop` (or `--dir <path>`), preserving existing `.env` customizations and any existing `ROOFTOP_VERSION` pin on re-run unless `--version` is passed.
- Opens `80/tcp`, `443/tcp`, `7881/tcp`, and `7882/udp` in `ufw` only if `ufw` is already active.
- Checks your public IP via `https://api.ipify.org` to detect cloud NAT unless you pass `--ip <ipv4>` or `--no-ip-probe`.

On first boot, Rooftop starts with automatic Let's Encrypt HTTPS and prints your one-time owner link:

```text
Rooftop is live!

  Server : https://chat.example.com
  Rooftop app : rooftop://chat.example.com/#owner=<one-time-key>
  Browser     : https://chat.example.com/#owner=<one-time-key>
```

Open that link in your browser (or paste it into **Add a server (`+`)** in the Desktop or Mobile app), create your local account (password accounts work with zero SMTP), and you become the server owner. Manage roles, members, login methods, SMTP, local accounts, and container health directly inside **Server settings → Self-hosted VPS** across Web, Desktop, iOS, and Android.

> **Security note on `#owner=` logs**: The one-time `#owner=` URL is printed to container stdout only on initial unclaimed boot and becomes invalid as soon as an owner claims the server. Claim it promptly, and avoid pasting raw startup logs into public tickets before claiming.

### Option C: Self-Hosting on Windows (Docker Desktop + WSL 2)

You can run the exact same standalone container on Windows 10/11 or Windows Server using **Docker Desktop** with the **WSL 2** backend:

1. Install [Docker Desktop for Windows](https://www.docker.com/products/docker-desktop/) (with WSL 2 enabled).
2. Open PowerShell, create a folder, and download the two compose files:

```powershell
mkdir rooftop; cd rooftop
curl.exe -fsSLO "https://raw.githubusercontent.com/rooftop-gg/rooftop/main/deploy/docker-compose.yml"
curl.exe -fsSLO "https://raw.githubusercontent.com/rooftop-gg/rooftop/main/deploy/Caddyfile"
"ROOFTOP_DOMAIN=chat.example.com" | Set-Content -Encoding ascii .env
docker compose up -d
docker compose logs -f rooftop
```

3. Forward ports `80/tcp`, `443/tcp`, `7881/tcp`, and `7882/udp` to your Windows host (and allow them in Windows Defender Firewall). For a quick local preview without a domain or Caddy, use `--local` inside WSL 2 (`curl -fsSL https://rooftop.gg/up | sh -s -- --local`) and open `http://localhost:4300`.

### Building from source instead of pulling the prebuilt image

If you cloned the repository and want to build locally:

```bash
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.build.yml up -d --build
```

## Upgrading

```bash
docker compose pull
docker compose up -d
```

Pin a specific release tag from GitHub Releases in `.env` (`ROOFTOP_VERSION=<tag>`) if you prefer explicit manual upgrades.

### Room permissions on upgrade

Public or private describes the server. Create a text or voice room, then use **Room settings > Access** to choose the whole server or selected roles. The See column controls visibility. A room invitation no longer substitutes for a role.

Before upgrading, stop the server and back up the data directory, including files and databases. Upgrade the server before updating clients. No migration flag is needed.

Each place automatically converts its key-protected rooms in a transaction before accepting connections. Text, voice and encrypted rooms switch to selected roles, never to the whole server. Active members who could use a key keep an individual **See** grant. Existing role permissions, explicit denials and bans remain in place. Guests, banned members and members who left receive no new grant. Rooms without key holders stay restricted. Room IDs, messages and files are preserved. Room links no longer grant access. Server invitations are unaffected.

Check access with both an authorized member and a member who never had access. Review individual grants as well as roles when revoking access. Restarting does not restore keys. To roll back, stop the server and restore the pre-upgrade backup and matching binary.

### Server descriptions

Under **Server settings > Description**, add Unicode symbols or use `[accent:★ Events]`, `[green:Open]` and `[gold:Weekend]`. Discover and the server card use theme colors. Keep labels short and avoid nesting. Other tags and HTML are displayed as text. Older clients may show the brackets.

## Backup & Restore

All server state (SQLite databases and uploaded files) lives in one directory (`ROOFTOP_DATA`, mounted on the `rooftop_data` Docker volume). Docker Compose prefixes volume names with your project directory name (`<project>_rooftop_data`).

**Backup (works regardless of directory name):**

```bash
VOL="rooftop_data"
PROJECT="$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
docker compose stop rooftop
docker run --rm -v "${PROJECT}_${VOL}:/data" -v "$PWD":/backup alpine \
  tar czf "/backup/rooftop-backup-$(date +%F).tar.gz" -C /data .
docker compose start rooftop
```

*(You can confirm the exact volume name anytime with `docker volume ls --filter name=rooftop_data`.)*

**Restore:**

```bash
VOL="rooftop_data"
PROJECT="$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
docker compose stop rooftop
docker run --rm -v "${PROJECT}_${VOL}:/data" -v "$PWD":/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/rooftop-backup-YYYY-MM-DD.tar.gz -C /data'
docker compose start rooftop
```

## Login Methods & SMTP (Optional)

Every login method is configurable live in **Server settings → Self-hosted VPS → Login & SMTP** with zero server restart, or via `ROOFTOP_AUTH_METHODS` (comma-separated: `code,password,passkey`):

- **Access control:** fresh standalone servers start open to anyone who has your server URL. Switch to **Invite only** in **Server settings → Overview** (enforces a secret `#i=<key>` invite link that you can copy or reset anytime), or set `ROOFTOP_PASSWORD` in `.env`.
- **Email + password (Argon2id):** enabled by default on standalone self-hosted servers so owners and members can create persistent accounts with **zero SMTP server**.
- **Email + 6-digit code:** passwordless sign-in via any standard SMTP server (Brevo, Resend SMTP, Mailgun, Postmark, Amazon SES, Scaleway, Gmail app password, OVH, Infomaniak, Fastmail, or your own mail server), configurable live in **Server settings → Self-hosted VPS → Login & SMTP** or via `ROOFTOP_MAIL_URL` + `ROOFTOP_MAIL_FROM`. Without SMTP, the first owner bootstrap code prints to server logs (and `ROOFTOP_MAIL_LOG=1` prints codes for other members on private LANs).
- **Passkey (WebAuthn):** Face ID, Touch ID, Windows Hello, or hardware security keys.

## Client Support & Self-Hosted Caveats

Room banners use a centered 8:1 crop. For the best results use a 1600 × 200 image. Room editors can check desktop and mobile previews before uploading. New banners are static PNGs. Existing files are displayed in the same frame without rewriting them.

| Client | Connecting to a self-hosted server |
| --- | --- |
| **Web (Browser)** | Direct: open `https://chat.example.com` (served directly by your container, zero calls to `rooftop.gg`) |
| **Desktop (Windows, macOS, Linux)** | Native: paste `https://chat.example.com` (or your invite / `#owner=` link) in **Add a server** (`+`) to pin it directly in the left rail with isolated local credentials |
| **Mobile (iOS, Android)** | Native: paste `https://chat.example.com` (or your invite / `#owner=` link) in **Add a server** (`+`) to pin it in the server rail with isolated credentials. With no rooftop.gg account, tap **Self-hosted server only?** on the sign-in page. Or open it in your mobile browser |

**Current self-hosted caveats to know upfront:**
- **Mobile background push notifications (APNs / FCM):** official App Store / Play Store builds register push tokens with Rooftop's managed push gateway, so standalone self-hosted servers do not yet send native iOS/Android background push notifications while the mobile app is suspended (in-app notifications and desktop notifications work normally).
- **LiveKit external IP discovery:** when `ROOFTOP_MEDIA_IP` is unset, embedded LiveKit enables `use_external_ip: true` (STUN lookup) to advertise your public IP for WebRTC. Set `ROOFTOP_MEDIA_IP=<your-public-ipv4>` (or `127.0.0.1` for local testing) to disable automatic STUN discovery.
- **Local usage metrics:** by default `rooftop-server` stores local aggregate usage counters in `usage.db` inside `ROOFTOP_DATA` (never sent externally). Set `ROOFTOP_METRICS_MODE=off` in `.env` to disable local metrics storage completely.
- **Moderation & legal responsibility:** as the operator of an independent server, you control access, uploads, retention, and moderation for your community. Non-encrypted channels and uploaded files are stored on your disk; E2EE rooms and DMs cannot be decrypted by the server.

## Using Nginx or Traefik Instead of Caddy

Proxy HTTP and WebSockets to port `4300` while keeping `7881/tcp` and `7882/udp` exposed directly on the host (WebRTC media never goes through HTTP reverse proxies).

When removing the `caddy` service from `docker-compose.yml`, expose port `4300` on loopback in the `rooftop` service so host Nginx can reach it:

```yaml
    ports:
      - "127.0.0.1:4300:4300/tcp"
      - "7881:7881/tcp"
      - "7882:7882/udp"
```

**Nginx (on the host):**

```nginx
server {
    listen 443 ssl http2;
    server_name chat.example.com;

    client_max_body_size 50M;

    location / {
        proxy_pass http://127.0.0.1:4300;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header CF-Connecting-IP "";
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }
}
```

**Traefik (labels on the `rooftop` service, sharing the Traefik Docker network — no host port `4300` needed):**

```yaml
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.rooftop.rule=Host(`chat.example.com`)"
  - "traefik.http.routers.rooftop.entrypoints=websecure"
  - "traefik.http.routers.rooftop.tls.certresolver=letsencrypt"
  - "traefik.http.services.rooftop.loadbalancer.server.port=4300"
```

## Optional Features (All Off by Default)

Everything stays self-contained unless you opt in via `.env` (every variable below is forwarded by [`deploy/docker-compose.yml`](../deploy/docker-compose.yml)):

- `ROOFTOP_KLIPY_KEY`: enables GIF search via KLIPY on `/api/gifs` (button is hidden when unset).
- `ROOFTOP_TRANSLATE_URL` + `ROOFTOP_TRANSLATE_KEY`: enables message translation (works with any OpenAI-compatible endpoint, including local Ollama/vLLM).
- `ROOFTOP_UPLOAD_MAX_MB`: optional per-file upload size limit in MB (`1` to `10240`, default `1100`; also editable live inside **Server settings**). Large files (`>= 16 MiB`) upload in resumable 8 MiB chunks straight to disk with minimal RAM usage.
- `ROOFTOP_CLAMD`: optional ClamAV daemon (`host:port` or Unix socket path) to scan uploaded non-E2EE files before storing them.
- `ROOFTOP_MEDIA_IP`: explicit public IPv4 for LiveKit (recommended behind cloud NAT and disables LiveKit STUN auto-discovery).
- `ROOFTOP_METRICS_MODE=off`: disables local `usage.db` aggregate counters completely.

## Multi-Region Voice (Optional)

By default, every voice room uses your server's primary LiveKit SFU. To serve low-latency voice in multiple regions (for example Europe + Singapore/Tokyo) from one Rooftop server, run a remote `livekit-server` in each extra region and set:

```env
ROOFTOP_MEDIA_REGION=eu-central
ROOFTOP_MEDIA_REGION_LABEL=Europe
ROOFTOP_MEDIA_REGIONS=[{"id":"ap-singapore","label":"Singapore","url":"https://lk-sg.example.com","clientUrl":"wss://lk-sg.example.com","key":"API...","secret":"..."}]
```

In the configuration of each remote `livekit-server`, set the same levels as the one Rooftop starts itself. Without them, the phones do not show a quiet voice as speaking, though everyone hears it:

```yaml
audio:
  active_level: 50
  min_percentile: 40
  update_interval: 300
```

Once 2 or more regions are configured, room admins see a **Voice region** selector in every voice room's settings (`Auto` or any configured region). Switching a live room's region seamlessly reconnects seated participants to the new SFU without leaving the room.

## Autonomous Regional Hosts & Node Monitoring (Optional)

Multi-place hubs can also delegate full places (SQLite text history, media files, WebSocket signaling, and local voice) to independent regional `rooftop-server` nodes while sharing one global account layer:

- On the primary front desk, configure `ROOFTOP_PLACE_HOSTS` (JSON array of `{id, label, domain, url, lat, lon}`) and a shared `ROOFTOP_PLACE_HOST_SECRET`.
- On each regional host, configure its own `ROOFTOP_PLACES` subdomain (for example `ap.example.com`), the same `ROOFTOP_PLACE_HOST_SECRET`, `ROOFTOP_ACCOUNTS=0`, and `ROOFTOP_ACCOUNT_KEY` set to the primary front desk's public ES256 JWK (never the private signing key) so regional places verify global account passes asymmetrically. Regional hosts sharing LiveKit SFUs automatically isolate their room namespaces (`h:<domain>:`, overridable via `ROOFTOP_MEDIA_NAMESPACE`).
- Multi-place hubs with the instance back office enabled monitor real-time CPU, RAM, disk, event-loop lag, active voice rooms, SFU RTT latency, and 60-minute load history across every host and voice relay.
- **Security note on remote session revocation:** session revocations and password changes are enforced immediately and persistently against SQLite on the primary server (`accounts.db`), but are not yet pushed automatically to autonomous regional place hosts (short-lived ES256 passes expire naturally within minutes, while place-local devices/passkeys/emails linked on a regional host stay valid until server-to-server revocation forwarding is added). If you require instant cross-region revocation of place-local credentials today, keep places on the primary host and use [Multi-Region Voice](#multi-region-voice-optional) for regional low-latency media.

## Troubleshooting

- **Voice connects then drops or stays silent behind NAT (AWS, Oracle Cloud, GCP)**: set `ROOFTOP_MEDIA_IP=<your-public-ipv4>` in `.env` and confirm `7882/udp` and `7881/tcp` are open in both your cloud security group and host firewall (`ufw`/`nftables`).
- **Browser asks for microphone permission but fails on HTTP**: browsers allow WebRTC microphones on HTTPS (or `localhost`) only. Make sure your DNS `A` record points to the server so Caddy issues a TLS certificate automatically.
- **Lost the first `#owner=` link**: run `docker compose logs rooftop | grep '#owner='`. Once claimed by an owner, the link disappears automatically.
