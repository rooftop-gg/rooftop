<p align="center">
  <a href="https://rooftop.gg">
    <img src="docs/rooftop-logo.svg" alt="Rooftop" height="60" />
  </a>
</p>

<h1 align="center">Just you, your friends, and voice.</h1>

<p align="center">
  <strong>Open-source, native voice, chat, and up to 1440p 60 fps screen sharing.</strong><br />
  Self-hostable in one Docker container. End-to-end encrypted voice, video, and screen sharing.<br />
  Opt-in E2EE for DMs, groups, and private channels. Not independently audited yet.
</p>

<p align="center">
  <a href="#download"><strong>Download</strong></a> &middot;
  <a href="https://rooftop.gg/app/">Web App</a> &middot;
  <a href="#self-host-in-one-container">Self-Host</a> &middot;
  <a href="docs/bots-and-migration.md">CLI &amp; MCP</a> &middot;
  <a href="docs/README.md">Docs</a> &middot;
  <a href="#contributors">Contributors</a>
</p>

<p align="center">
  <a href="LICENSES/Apache-2.0.txt"><img src="https://img.shields.io/badge/Clients-Apache--2.0-6C5BFF?style=flat-square" alt="Clients Apache-2.0" /></a>
  <a href="LICENSES/AGPL-3.0-only.txt"><img src="https://img.shields.io/badge/Server-AGPL--3.0--only-38BDF8?style=flat-square" alt="Server AGPL-3.0-only" /></a>
  <a href="#native-on-every-platform"><img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Web%20%7C%20iOS%20%7C%20Android-232530?style=flat-square" alt="Windows, macOS, Linux, Web, iOS, and Android" /></a>
  <a href="#self-host-in-one-container"><img src="https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-34E58C?style=flat-square" alt="Docker amd64 and arm64" /></a>
</p>

<p align="center">
  <img src="docs/rooftop-preview.webp" alt="Rooftop live chat, end-to-end encrypted voice room, and Counter-Strike 2 screen sharing" width="100%" /><br />
  <sub>Chat, E2EE voice, and live screen sharing in one self-hosted server &middot; Gameplay from our own session (not affiliated with Valve)</sub>
</p>

## Download

| Platform | Install |
| --- | --- |
| **Windows 10/11** | [Windows Installer (signed)](https://dl.rooftop.gg/rooftop-windows-setup.exe) |
| **macOS** | [Apple Silicon (notarized)](https://dl.rooftop.gg/rooftop-mac-arm64.dmg) &middot; [Intel (notarized)](https://dl.rooftop.gg/rooftop-mac-x64.dmg) |
| **Linux** | [AppImage (X11 &amp; Wayland)](https://dl.rooftop.gg/rooftop-linux.AppImage) |
| **iOS** | [Apple App Store](https://apps.apple.com/app/id6841462388) |
| **Android** | [Google Play](https://play.google.com/store/apps/details?id=gg.rooftop.Rooftop) |
| **Browser** | [rooftop.gg/app](https://rooftop.gg/app/) (or embedded in your self-hosted server) |

## Self-Host in One Container

Run your own private server (chat, voice, 1440p 60 fps screen sharing, local accounts, webhooks, MCP, and embedded web UI) in a single container (`amd64` / `arm64`). Everything stays in one `/data` volume (SQLite + embedded LiveKit) with **zero outbound calls to `rooftop.gg`**.

```sh
mkdir -p rooftop && cd rooftop
curl -fsSLO "https://raw.githubusercontent.com/rooftop-gg/rooftop/main/deploy/docker-compose.yml"
curl -fsSLO "https://raw.githubusercontent.com/rooftop-gg/rooftop/main/deploy/Caddyfile"
printf 'ROOFTOP_DOMAIN=chat.example.com\n' > .env && chmod 600 .env
docker compose up -d && docker compose logs -f rooftop
```

<details>
<summary><strong>Or use the Ubuntu / Debian VPS installer script</strong></summary>

```sh
curl -fsSL https://rooftop.gg/up -o install-server.sh && less install-server.sh
sh install-server.sh chat.example.com
```

</details>

See [docs/self-hosting.md](docs/self-hosting.md) for Windows (Docker Desktop + WSL 2), building from source, Nginx/Traefik, backups, optional SMTP, and multi-region voice relays.

## Native on Every Platform

- **Native clients everywhere:** Rust + [GPUI](https://www.gpui.rs/) on Windows, macOS, and Linux, native SwiftUI on iOS, native Kotlin &amp; Jetpack Compose on Android, plus a lightweight Web client.
- **Voice &amp; streaming built for friends and teams:** local AI noise suppression ([DeepFilterNet3](docs/noise-suppression.md)), keyboard click filtering, LiveKit WebRTC, and up to 1440p 60 fps screen sharing.
- **End-to-end encrypted calls:** OpenMLS (hybrid X-Wing key exchange) + SFrame on voice, video, and screen sharing with a 30-digit Privacy Code; opt-in E2EE on DMs, groups, and private channels; standard server text channels stay server-stored for history and search. Not independently audited yet.

<table>
  <tr>
    <td align="center" width="33.3%">
      <img src="docs/shots/desktop-windows.webp" alt="Rooftop native Rust and GPUI desktop app on Windows 11 in a live end-to-end encrypted voice room with screen sharing" width="100%" /><br />
      <sub><b>Windows 11</b> &middot; Native Rust + GPUI</sub>
    </td>
    <td align="center" width="33.3%">
      <img src="docs/shots/desktop-macos.webp" alt="Rooftop native Rust desktop app on macOS in a live E2EE voice room with screen sharing" width="100%" /><br />
      <sub><b>macOS</b> &middot; Native Rust + GPUI</sub>
    </td>
    <td align="center" width="33.3%">
      <img src="docs/shots/desktop-ubuntu.webp" alt="Rooftop native Rust desktop app on Ubuntu Linux in a live E2EE voice room with screen sharing" width="100%" /><br />
      <sub><b>Ubuntu Linux</b> &middot; Native Rust + GPUI</sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" valign="middle" width="52%">
      <img src="docs/shots/desktop-web.webp" alt="Rooftop Web browser client in a live E2EE voice room with screen sharing" width="100%" /><br />
      <sub><b>Web</b> &middot; Hosted or self-hosted</sub>
    </td>
    <td align="center" valign="middle" width="24%">
      <img src="docs/shots/mobile-ios.webp" alt="Rooftop native SwiftUI iOS app in a live E2EE voice call with screen sharing" width="100%" /><br />
      <sub><b>iOS</b> &middot; SwiftUI</sub>
    </td>
    <td align="center" valign="middle" width="24%">
      <img src="docs/shots/mobile-android.webp" alt="Rooftop native Kotlin Compose Android app in a live E2EE voice call with screen sharing" width="100%" /><br />
      <sub><b>Android</b> &middot; Kotlin Compose</sub>
    </td>
  </tr>
</table>

## Rooftop vs Discord, TeamSpeak &amp; Element

| Capability | Rooftop | Discord | TeamSpeak | Element / Matrix |
| --- | --- | --- | --- | --- |
| **Desktop client** | Native Rust + GPUI | Electron | Native C++ / Qt | Electron |
| **Mobile clients** | Native SwiftUI &amp; Kotlin | React Native | Native mobile | Native Element X |
| **Self-hosting** | Single Docker container | Hosted only | Voice server | Homeserver + MatrixRTC |
| **Voice &amp; video E2EE** | OpenMLS (X-Wing) + SFrame | DAVE (MLS + SFrame) | Transport TLS | MatrixRTC / LiveKit E2EE |
| **Message E2EE** | Opt-in (DMs, groups, private rooms) | No | No | Default (Olm/Megolm) |
| **Screen sharing** | Up to 1440p 60 fps | 720p 30 fps (free) / 4K 60 fps (Nitro) | Screen sharing | WebRTC |
| **License** | Apache-2.0 clients &middot; AGPL-3.0 server | Proprietary | Proprietary | Apache-2.0 / AGPL-3.0 |

Discord leads on public community ecosystems and OAuth2 bots, Element / Matrix leads on open federation and mature audits, and TeamSpeak has decades of battle-tested voice ops. Rooftop focuses on fast, native, self-hosted or hosted rooms.

## Security, Privacy &amp; Docs

- **[Cryptography &amp; Threat Model](docs/cryptography.md):** OpenMLS (hybrid X-Wing key exchange) + SFrame, Key Transparency, scope and known limitations (**no independent third-party audit yet**).
- **[Privacy &amp; Telemetry](docs/privacy.md):** zero third-party analytics SDKs in the app; zero outbound calls from self-hosted servers.
- **[CLI, Webhooks &amp; MCP](docs/bots-and-migration.md):** native CLI ([`clients/cli/`](clients/cli/)), Streamable HTTP MCP server (17 scoped tools), and Discord/GitHub webhooks.
- **[Signed Builds &amp; Reproducible Crypto](docs/reproducible-builds.md):** signed Windows installers, notarized macOS DMGs, and deterministic `node tools/verify-reproducible.mjs` crypto verification.
- **[Contributing &amp; Building](.github/CONTRIBUTING.md):** requires Node.js 20+, [Bun](https://bun.sh/), and Rust 1.85+ (`npm install && npm run verify`). See [clients/desktop/README.md](clients/desktop/README.md), [docs/README.md](docs/README.md), and [SECURITY.md](.github/SECURITY.md).

## Contributors

Huge thank you to everyone who built Rooftop from day one:

<table>
  <tr>
    <td align="center" valign="top" width="16.6%">
      <a href="https://github.com/alexfrih"><img src="https://github.com/alexfrih.png?size=128" width="60" height="60" alt="@alexfrih" /><br /><sub><b>@alexfrih</b></sub></a><br /><sub>Architecture, clients &amp; server</sub>
    </td>
    <td align="center" valign="top" width="16.6%">
      <a href="https://github.com/leGrandHeri"><img src="https://github.com/leGrandHeri.png?size=128" width="60" height="60" alt="@leGrandHeri" /><br /><sub><b>@leGrandHeri</b></sub></a><br /><sub>Rust audio, UX &amp; voice</sub>
    </td>
    <td align="center" valign="top" width="16.6%">
      <a href="https://github.com/Ludus78"><img src="https://github.com/Ludus78.png?size=128" width="60" height="60" alt="@Ludus78" /><br /><sub><b>@Ludus78</b></sub></a><br /><sub>Events, Android &amp; notes</sub>
    </td>
    <td align="center" valign="top" width="16.6%">
      <a href="https://github.com/capponuts"><img src="https://github.com/capponuts.png?size=128" width="60" height="60" alt="@capponuts" /><br /><sub><b>@capponuts</b></sub></a><br /><sub>Chat, roles, GIFs &amp; Radio</sub>
    </td>
    <td align="center" valign="top" width="16.6%">
      <a href="https://github.com/Castella1039"><img src="https://github.com/Castella1039.png?size=128" width="60" height="60" alt="@Castella1039" /><br /><sub><b>@Castella1039</b></sub></a><br /><sub>Metrics &amp; diagnostics</sub>
    </td>
    <td align="center" valign="top" width="16.6%">
      <a href="https://github.com/matc26"><img src="https://github.com/matc26.png?size=128" width="60" height="60" alt="@matc26" /><br /><sub><b>@matc26</b></sub></a><br /><sub>PipeWire &amp; tooling</sub>
    </td>
  </tr>
</table>

And a massive thank you to everyone who joined the open alpha, tested early builds, reported bugs, and shared feedback across every platform. Your reports, ideas, and edge cases shaped Rooftop into what it is today.

See [CONTRIBUTORS.md](docs/contributors.md) for individual shoutouts and profile links.

## License

- **Clients, protocol, tools, deploy configs, and docs:** **Apache-2.0** ([LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt), no CLA required).
- **Server and edge workers (`server/`, `worker/`):** **AGPL-3.0-only** ([LICENSES/AGPL-3.0-only.txt](LICENSES/AGPL-3.0-only.txt)). Commercial licenses are available from Solar Beam SAS (`hello@solarbeam.studio`); PRs touching `server/` or `worker/` include a non-exclusive dual commercial license grant (see [CONTRIBUTING.md](.github/CONTRIBUTING.md)).
- **Published by Solar Beam SAS** (Paris, France). See [LICENSE](LICENSE), [NOTICE](NOTICE), and [TRADEMARK.md](docs/trademark.md).
