# Rooftop Release Note Fragments (`shared/changelog/`)

Every user-visible app commit adds one `.json` file here in the **same commit** as its code change.
Never edit `shared/notes.ts` or `shared/notes-lang.json` (frozen historical archive up to `Rooftop 3906`).

## Why

- Zero merge conflicts when multiple people or AI agents ship concurrently.
- Version numbers (`BASE_OFFSET + rev-list --count`) and UTC timestamps are computed automatically from git by `tools/build-notes.mjs`, never hand-typed.
- Editing a fragment updates `dl.rooftop.gg/notes.json` alone in seconds and **never triggers** Desktop, Web, iOS, or Android app rebuilds.

## File Naming & Schema

Name files lowercase, e.g. `2026-12-26-short-slug.json` (`^[a-z0-9][a-z0-9._-]{2,80}\.json$`).

```json
{
  "items": [
    {
      "on": "desktop web",
      "kind": "fixed",
      "fr": "Phrase claire et courte pour les utilisateurs (moins de 120 caractères).",
      "en": "Clear, short sentence for users (under 120 characters).",
      "es": "...",
      "es-419": "...",
      "pt": "...",
      "pt-PT": "...",
      "de": "...",
      "ja": "...",
      "zh-CN": "...",
      "zh-TW": "...",
      "ar": "..."
    }
  ]
}
```

## Rules (enforced by `node tools/check-changelog.mjs`)

- `kind`: one of `new`, `better`, `fixed`.
- `on`: space-separated list from `all`, `desktop`, `phones`, `web`, `windows`, `mac`, `linux`, `android`, `ios`. Must cover at least one platform touched by the commit.
- All **11 locales** (`fr`, `en`, `es`, `es-419`, `pt`, `pt-PT`, `de`, `ja`, `zh-CN`, `zh-TW`, `ar`) are required on every item.
- Plain user-facing words, **under 120 characters** for FR/EN, **zero em-dashes or en-dashes**, **zero generic filler** (`improvements and fixes`), and no developer jargon or filenames.
- **Internal app commits** (zero user-visible change): instead of a fragment, add a commit trailer line `Changelog: none (<concrete reason, >= 8 chars>)`. It applies only to that single commit.
- Server-only, test-only, tool-only, or doc-only commits need neither a fragment nor a trailer.
- Validate locally before pushing: `node tools/check-changelog.mjs` (runs automatically inside `npm run verify` and pre-push hooks).
