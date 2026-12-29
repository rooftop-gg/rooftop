# Voice and live streaming work plan

Proposed order of work for voice and live streaming features. Each feature implemented in source still requires device testing on its target platforms.

## Shared work first

**Hover before joining.** Keep one preview path for voice and streaming. The [desktop card](../clients/desktop/src/ui/app/render/live_preview.rs) requests a picture on hover and joins on click. The [web sidebar](../clients/web/app/spaces/contact-book.ts) also requests a thumbnail. The [server](../server/place/answers/watch.ts) checks room access and an active share. It stores a JPEG for up to 45 seconds. The desktop client reuses a picture for 10 seconds.

The desktop regression tests cover a failed refresh, a space change, and an old response arriving after a share restarts. The [server test](../server/place/stream-preview.test.ts) checks that a viewer can fetch the preview before joining and loses it after the share stops. Keep these tests in both release checklists. On web, repeat the switch between two spaces with matching channel and member IDs, including a delayed response. Scope the browser cache to the space and revoke stale object URLs if the old thumbnail reappears.

**Mobile screen sharing.** Android (`MediaProjection` via `CallService`) and iOS (`iOS 27+` in-process `ScreenCaptureKit`, excluding iOS apps running on Mac) both broadcast and view E2EE shared screens; earlier iOS versions view shared screens only (verified by `shared/phones-do-not-share.test.ts` and `clients/ios/App/RooftopApp/Sources/RooftopApp/Core/VoiceEngine.swift`).

## Voice

| Order | Findings and proposed change | Acceptance check |
| --- | --- | --- |
| 1. Camera | [Camera capture](../clients/desktop/crates/rooftop-rtc/src/video/camera.rs) already mirrors the local preview. [Blur](../clients/desktop/crates/rooftop-rtc/src/video/blur.rs) uses a radial mask. Keep it as a low-cost option. Evaluate subject segmentation separately if off-centre faces are a problem. | Hold up readable text. Only the local preview should flip. Check blur with two people, a face at the edge, and a slow CPU. |
| 2. Game overlay | [Settings](../clients/desktop/src/ui/settings/appearance/overlay.rs) already cover mentions and private messages. Add device-local overrides for a chosen game, with inherit, hide and show. Apply streamer privacy settings last. | Switch between two games and the desktop. An unknown game inherits global settings. A game override cannot expose a hidden message or steal input. |
| 3. Priority speaker | Keep permission on the server. Reuse the room role checks in [voice handling](../server/place/messages/voice.ts). Pass the active priority state to listeners and lower other voice tracks locally. | Test two simultaneous priority speakers, loss of role, mute, disconnect and fast room switches. Restore prior gains and preserve individual mutes. |
| 4. Conference rooms | Build on speaker permissions. Separate audience, request to speak, accepted speaker and moderator. Enforce speaking rights on the server and keep ordinary voice rooms compatible. | A listener cannot publish before approval. After demotion or reconnection the previous grant cannot restore speech. Test moderator departure and queue cleanup. |
| 5. System volume | [The mixer](../clients/desktop/crates/rooftop-audio/src/audio/shared/mix.rs) lowers Rooftop radio during speech. System-wide attenuation is separate. Prototype opt-in application-level control on Windows, then assess PipeWire and CoreAudio independently. | Exclude Rooftop itself. Preserve manual volume changes, restore on disconnect or device change and leave unsupported systems untouched. |
| Throughout. Media encryption | The [desktop media client](../clients/desktop/crates/rooftop-rtc/src/livekit_client/e2ee.rs) already integrates LiveKit with MLS and SFrame. Keep this path. No second protocol is needed for the requested outcome. | Before releasing any new media source, verify voice, camera and screen with two clients, a late join, a departure and reconnection. Check that the UI reports any unavailable protection. |

## Live streaming

| Order | Findings and proposed change | Acceptance check |
| --- | --- | --- |
| 1. Linux Watch Together | [The inline player](../clients/desktop/crates/rooftop-embed/src/watch/linux/inline.rs) and [input surface](../clients/desktop/crates/rooftop-embed/src/watch/surface.rs) exist. Verify the packaged player before building a replacement. | On X11 and Wayland check join, seek, keyboard focus, resize, browser restart and leave. Verify a missing browser gives an actionable fallback and no child process survives exit. |
| 2. Clip trimming | [Instant clips](../clients/desktop/crates/rooftop-audio/src/recorder/mod.rs) use a rolling audio buffer. Start with non-destructive in/out points and preview in the [local library](../clients/desktop/src/ui/modals/clips_library.rs). Export to a new file. | Test first and last samples, empty and reversed ranges, cancellation and full disk. The original remains playable. |
| 3. Separate game and voice tracks | Capture authorised voice and game audio separately before mixing. Use the existing [screen audio source](../clients/desktop/crates/rooftop-rtc/src/livekit_client/screen.rs) as the starting point. Existing mixed clips cannot recover independent sources. | Export a recording with a sync cue, game-only and voice-only sections. Check alignment after device changes. Excluded voices must be absent from every track. |
| 4. HDMI capture | Compare [camera inputs](../clients/desktop/crates/rooftop-rtc/src/video/camera.rs) with the [screen and window picker](../clients/desktop/crates/rooftop-rtc/src/video/targets.rs). Test one USB capture card before adding a dedicated source picker. | Verify an Elgato and a second device with HDMI audio, unplug, reconnect, busy device, preview and cancel. No audio should be sent twice. |
| 5. HDR | [Screen frames](../clients/desktop/crates/rooftop-rtc/src/video/screen.rs) currently pass through I420. Validate source colour metadata and SDR tone mapping before negotiating end-to-end HDR. | Compare known dark and bright patches on SDR and HDR receivers. Test a mixed audience, monitor switch and hardware encoder fallback. Keep SDR available when metadata is missing. |

## Reproducing the checks

Run the following from the repository root. The camera and recorder checks use synthetic data. They cannot establish real capture-card compatibility or physical camera quality.

```sh
bun test server/place/stream-preview.test.ts
cd clients/desktop
cargo test --locked -- stream_hover_preview stream_preview_drops stopped_share_discards
cargo test --locked -p rooftop-rtc -p rooftop-audio --lib -- the_mirror_is_on radial_bg_blur no_clips_peers
```
