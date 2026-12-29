# Rooftop Documentation

Canonical index of all product, architecture, security, operations, and engineering guides for Rooftop.

All documentation files in this directory use lowercase `kebab-case.md` filenames and must stay registered here and in [`AGENTS.md`](../AGENTS.md) (enforced automatically by `tools/check-web-gate.mjs`).

## Product & Design

| Document | Scope |
| --- | --- |
| [`design.md`](design.md) | Product, presence, navigation, room, cold-start, and parity invariants across all clients. |
| [`artistic-direction.md`](artistic-direction.md) | Visual, 3D, color palette, typography, sound, and motion language. |
| [`accessibility.md`](accessibility.md) | Native desktop screen-reader (AccessKit) architecture, rules, and test coverage. |

## Security, Privacy & Builds

| Document | Scope |
| --- | --- |
| [`cryptography.md`](cryptography.md) | Source-mapped post-quantum E2EE (OpenMLS X-Wing + SFrame), Key Transparency, vault, and threat model. |
| [`reproducible-builds.md`](reproducible-builds.md) | Deterministic `rooftop-crypto` WASM and self-hosted web verification, plus Key Transparency auditing. |
| [`privacy.md`](privacy.md) | Privacy boundary, self-hosted vs managed data flows, and scrubbed crash diagnostics. |
| [`../.github/SECURITY.md`](../.github/SECURITY.md) | Supported versions and private vulnerability reporting policy. |

## Operations & Self-Hosting

| Document | Scope |
| --- | --- |
| [`self-hosting.md`](self-hosting.md) | Standalone Docker Compose setup, in-app Server settings, login methods, SMTP, multi-region voice relays, and autonomous regional hosts. |

## Voice, Media & Messaging

| Document | Scope |
| --- | --- |
| [`calls.md`](calls.md) | Voice/call failure ledger and the regression tests that keep every past failure fixed. |
| [`voice-and-live.md`](voice-and-live.md) | Voice and live-streaming feature roadmap, invariants, and verification commands. |
| [`noise-suppression.md`](noise-suppression.md) | Built-in local microphone filters (DeepFilterNet3) and external Krisp virtual-mic setup. |
| [`sending.md`](sending.md) | Unified message and file delivery state machine across Web, Desktop, iOS, and Android. |

## Developer Platform & Integrations

| Document | Scope |
| --- | --- |
| [`bots-and-migration.md`](bots-and-migration.md) | Bots, webhooks, scoped agent API, MCP parity, and Discord migration guide. |

## Repository & Module Guides

- [`../README.md`](../README.md) — Project overview, quick start, release lifecycle, and split licensing.
- [`../AGENTS.md`](../AGENTS.md) — Master engineering, verification, release, and AI agent workflow guide.
- [`../.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md) — Pull request rules, parity contracts, and contributor licensing.
- [`contributors.md`](contributors.md) — Pre-open-source builders, thank-you shoutouts, and GitHub profile links.
- [`trademark.md`](trademark.md) — Trademark usage rules for forks, hosting, and brand assets.
- [`../clients/desktop/README.md`](../clients/desktop/README.md) — Native Rust + GPUI desktop client build and test notes.
- [`../clients/cli/SKILL.md`](../clients/cli/SKILL.md) — Rooftop Agent CLI skill specification.
- [`../shared/changelog/README.md`](../shared/changelog/README.md) — Per-commit 11-locale release note fragment format.
