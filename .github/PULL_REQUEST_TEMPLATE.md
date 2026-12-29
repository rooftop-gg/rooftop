## Summary

<!-- Describe what this PR changes and why. Link any related issue. -->

## Contributor Checklist

- [ ] `npm run verify` passes locally (and `cd clients/desktop && cargo test` when touching `clients/desktop/` or `shared/`).
- [ ] **No version bump on feature/fix PRs**: `package.json`, `package-lock.json`, `clients/desktop/Cargo.toml`, `clients/desktop/Cargo.lock`, and frozen `shared/notes.ts` were not edited (maintainers cut tagged `vN` stable releases).
- [ ] **Release notes**: describe any user-visible change in plain English (or French) in the Summary above. External contributors do **not** need to translate into 11 locales (add `Changelog: none (external PR)` if needed, and maintainers will generate the 11-locale fragment on merge).
- [ ] **Cross-platform compatibility (Expand-then-Contract)**: any wire/protocol change is additive with optional fields, `PROTOCOL` was not bumped, and older Web, Desktop, iOS, Android clients and self-hosted servers remain compatible.
- [ ] **Parity & translations (maintainers can help)**: English strings added if needed; maintainers can complete the remaining 10 locales and multi-OS screenshots on merge.
- [ ] **Tests & evidence**: regression test included for bug fixes; before/after screenshots or short clips attached for UI/media changes.
- [ ] **Client/shared/tools license (`Apache-2.0`)**: my contributions outside `server/` and `worker/` are submitted under [Apache-2.0](../LICENSES/Apache-2.0.txt) per [CONTRIBUTING.md](CONTRIBUTING.md).
- [ ] **Server/worker dual commercial grant (required before merge if touching `server/` or `worker/`)**: I explicitly confirm that my contributions to `server/` and `worker/` in this pull request are licensed under both [AGPL-3.0-only](../LICENSES/AGPL-3.0-only.txt) and the perpetual, worldwide, non-exclusive, royalty-free, irrevocable, transferable commercial license grant to Solar Beam SAS (and its affiliates, successors, and assigns) in [CONTRIBUTING.md](CONTRIBUTING.md), and that I have full authority (including employer permission where applicable) to grant these rights.
