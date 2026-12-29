# Security Policy

## Supported Versions

Security fixes are shipped on the latest release of the Rooftop desktop app (`dl.rooftop.gg`), web app (`rooftop.gg/app/`), and voice server from `main`.

## Scope

See [docs/cryptography.md](../docs/cryptography.md) for our source-mapped cryptographic baseline, threat model, shipped post-quantum E2EE implementation (OpenMLS X-Wing + SFrame + Key Transparency), and explicit known limitations. No independent third-party cryptographic audit has been conducted yet; we welcome adversarial review and responsible vulnerability reports.

We especially welcome responsible reports covering:
- Post-quantum E2EE messaging/voice/attachments (`rooftop-crypto`, OpenMLS X-Wing, SFrame), Key Transparency (`rooftop-kt-v1`), Account Key Vault, and client-side downgrade protections.
- Desktop self-updater integrity, archive/installer verification, or sandbox escapes.
- Authentication, pass verification, session cookies, RBAC/moderation, or invite-token isolation.
- SSRF, webhook validation, media HMAC signing, or metadata/EXIF leaks.
- Audio/video capture or screen-sharing permission boundary issues.

## Reporting a Vulnerability

Please do not open public GitHub issues for security vulnerabilities.

Report them privately through one of these channels:

1. **GitHub Private Vulnerability Reporting (preferred):** open a draft advisory at `https://github.com/rooftop-gg/rooftop/security/advisories/new`.
2. **Email:** send details to `hello@solarbeam.studio` with `[Security] rooftop-gg/rooftop` in the subject line.

Please include:
- Affected component (desktop version + OS, web app, server, or worker).
- Minimal reproduction steps or proof of concept.
- Potential security impact.

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
