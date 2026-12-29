# Rooftop Artistic Direction

Canonical visual, 3D, UI, sound, and motion language for Rooftop across desktop, web, mobile, marketing, and store assets.

## 1. Core Identity

- **Concept**: A quiet night rooftop with friends. Warm human presence inside a fast, machined pro tool.
- **Restraint**: Less is more. Generous negative space, readable smoked-glass surfaces, zero visual clutter, zero gamified spam.
- **Tactile contrast**: Cool nocturnal slate and Electric Violet balanced by warm amber string lights (`#F6D277`) and live Emerald voice signals (`#34E58C`).
- **Verbal identity & positioning**: Lead hero headlines, repository descriptions, Social Preview cards, and Store titles with Rooftop's own voice (*Just you, your friends, and voice.*) and concrete user outcomes (native voice, chat, up to 1440p 60 fps screen sharing, self-hostable, post-quantum E2EE calls). Never define Rooftop as `"Discord alternative"` on hero surfaces; keep competitor comparisons strictly inside dedicated comparison pages, mid-README comparison tables, and search topics.

## 2. Brand Mark and Wordmark

- **Primary mark**: **R-Blade** inside a rounded squircle (`rx=112` on `512x512`) with the Electric Violet diagonal gradient (`#7665FF` -> `#6C5BFF` -> `#4435CC`) and a crisp white slashed `R`.
- **Signature geometry**: The R-Blade slash rises at `21.8 deg` (exact slope `2:5`). Diagonal wipes, highlights, and motion graphics echo this angle.
- **Monochrome marks**: Pure white on dark obsidian surfaces, pure black on paper/light surfaces, Electric Violet as accent mark.
- **Wordmark**: Outlined `ROOFTOP` and `ROOFTOP.GG` set in spaced uppercase `Plus Jakarta Sans` 800.

## 3. Color System and Themes

### Core Brand Swatches
- **Obsidian** `#111216` (primary dark workspace canvas in `shared/design/tokens.json`) and **Night Closing** `#090812` (video end cards).
- **Electric Violet** `#6554FA` (gradient `#7665FF` -> `#4435CC`, primary brand action).
- **Soft Violet** `#9E92FF` (text highlight on dark surfaces).
- **Paper White** `#F7F7FA` (primary ink on dark, light surface).
- **Emerald Live** `#34E58C` (active voice, live broadcast, online presence).
- **Warm Amber** `#F6D277` (string lights, warmth, rewards, owner crown, domain accent).

### Official App Palettes (`shared/design/tokens.json` & `clients/web/themes.ts`)
| Palette | Mode | Ground | Accent | Role |
|---|---|---|---|---|
| `obsidian` | Dark | `#111216` | `#6554FA` | Default dark workspace |
| `onyx` | Dark | `#000000` | `#6D5CFF` | Pure OLED black |
| `sumi` | Dark | `#1A1D1E` | `#6E95AB` | Neutral ink charcoal |
| `ruri` | Dark | `#10172C` | `#4470EE` | Midnight rain blue |
| `hinoki` | Dark | `#1B1713` | `#C7925B` | Warm dusk wood |
| `paper` | Light | `#F4F2ED` | `#5645E8` | Warm daylight paper |

### Built-in Ambiances (`shared/ambiances.ts`)
Four native full-window scenes (`nuit`, `crepuscule`, `pluie`, `matin`), each pairing a rooftop backdrop with a calibrated intensity curve (`0..100`) and smoked-glass readability veils (WCAG AA+ over the message zone):
- Warm hanging string lights tucked under the top bar.
- Soft-focus city skyline across the horizon.
- Quiet black cat mascot resting on the right parapet.
- Tinted smoked-glass panels (`1px` subtle borders, soft backdrop blur) over a calm lower chat region.

## 4. Typography

- **In-app UI / Body (Desktop, Web, iOS, Android)**: `Barlow` (regular & medium weights, bundled under SIL OFL-1.1), with `Barlow Condensed` for compact uppercase labels and `Anton` for expressive display accents (plus `Noto Sans Devanagari`, `Noto Serif Display`, and `Fantasque Sans Mono` where used by chat styles or scripts).
- **Marketing & Editorial Headlines**: `Plus Jakarta Sans` (weights `700` and `800`, tight tracking `-0.035em`) paired with `Inter` for marketing copy and `JetBrains Mono` for bitrates, codecs, latency, crypto primitives, and CLI / Docker snippets.
- **Editorial two-tone headline rhythm**: Line 1 in Paper White (`#F7F7FA`), Line 2 in solid Soft Violet (`#9E92FF`), Emerald (`#34E58C`), or Warm Amber (`#F6D277`). Never apply CSS gradient fills to headline text.

## 5. 3D World, Mascots, Icons, and Emojis

- **3D style**: Restrained matte painterly aesthetic (Riot / Fortiche minimalism). Soft twilight rim lighting, matte streetwear fabrics (`Roughness 0.78-0.92`), wide negative space, zero glossy plastic highlights.
- **Rooftop cast**: Two friends chilling on the parapet with an open laptop running Rooftop, plus the **black cat mascot** with golden eyes.
- **Collector rewards**: 3D extruded pixel-gold animated badges (`Early '26 R`, `Werewolf`, `O4B`) and a twilight 3D collector crate as tactile golden punctuation over the dark obsidian UI.
- **Isometric worlds**: Clean architectural rooftop diorama (water tower, brick parapet, warm string lights, indigo twilight) extending into stylized day/sunset biomes.
- **UI Icons**: Custom monochrome SVG set (crisp geometric strokes, pixel-checked at `16-64 px`).
- **Custom Emojis**: 108 in-house emojis with bold ink outlines and cel-shading matching the illustrated avatars, calibrated with zero halo on `obsidian`, `onyx`, and `paper`.

## 6. Sound Direction (`tools/synth-sounds.py`, `tools/synth-soundbox.py`)

- **Unified harmonic world**: **D major / B minor 9** across all interface chimes and soundbox cues, loudness-calibrated to ITU-R BS.1770-4.
- **Five tactile materials** (zero cartoon boings, zero flat synthetic drones):
  1. **Room presence** (`join`, `leave`, `enter`, `out`): short smoked-glass and velvet-felt magnetic pulses (up = arrive, down = leave).
  2. **Hardware switches** (`mute`, `unmute`, `deafen`, `pttOn`, `pttOff`): machined anodized-metal and matte-rubber mechanical detents.
  3. **Chat and social** (`message`, `mention`, `wizz`, `knock`): warm Rhodes Crepuscule chimes, rosewood marimba, and tight haptic knock.
  4. **Broadcast and live** (`shareOn`, `shareOff`): luminous LIVE chord bloom.
  5. **Calls and soundbox**: late-night lounge Rhodes-vibraphone ringtone, velvet muted brass, brushed jazz drums, and warm summer night crickets.

## 7. Motion Graphics and Video Grammar

- **Easing**: Fast attack, silky expo-out settle (`cubic-bezier(0.22, 1, 0.36, 1)`), subtle vertical float on resting pills, zero jittery bounce.
- **Native UI overlays**: Floating smoked-glass voice and live pills (`LIVE · 1440p60`, emerald active speaker rings, live audio waveform bars, `+ Wizz`, custom emojis) bursting slightly outside device frames.
- **Transitions**: `21.8 deg` R-Blade diagonal wipes, atmospheric crossfades across the 4 Ambiances, and crisp beat-locked cuts.
- **Closing card (mandatory across all films)**: Solid `#090812` night ground, subtle centered Electric Violet ambient halo, crisp flat SVG R-Blade icon, spaced `ROOFTOP` wordmark, one short tagline, and bare `rooftop.gg` domain (`<= 0.02/255` static tail stability).

## 8. Out of Direction (Do Not Use)

- Retired early red/crimson fantasy UI and forged-iron panel frames.
- Retired tropical-island trailer styling.
- Generic hacker/surveillance aesthetics (red CV bounding boxes, `x: y:` tracking reticles, green-on-black terminals, white halftone flash bangs, B&W ASCII matrix bursts).
