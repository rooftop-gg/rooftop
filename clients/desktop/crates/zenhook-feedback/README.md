# zenhook-feedback, for Windows, Mac and Linux apps

Everything of the feedback panel but the window: the draft, the dictation, the pictures, what was sent and the
answers. The app draws it with its own toolkit.

| File | What it does |
| --- | --- |
| `feedback.rs` | `Feedback`: the one handle an app uses, and `View`: what to draw |
| `draft.rs`, `dictation.rs`, `sound.rs` | the rules, with no device, no network and no clock |
| `mic.rs`, `http.rs`, `capture/` | the microphone, the requests, the picture of the app's own window |
| `secret.rs` | what opens the answers, in a file only its owner can read |
| `picture.rs`, `words.rs`, `api.rs` | JPEG at 0.85 in 1600 x 2400, the five languages, the four calls |

## Features, all on by default

- `http`: requests through ureq and rustls. Off: give a `Transport` to `Feedback::with`.
- `microphone`: cpal. On Linux it links libasound. Off: push the sound to `Feedback::dictate_from`.
- `capture`: `capture_own_window` and `Mark`. Off: `Picture::from_rgba`.

## The picture

Only a window proven to be this process's, or a typed `NotPossible`. The screen is never read.

| System | How | No picture when |
| --- | --- | --- |
| Windows | the window draws itself (`PrintWindow`) | another process owns it, minimized, blank |
| macOS | the window server's image of that window, main thread, no permission asked | same |
| X11 | the image the compositor keeps of it, owner told by the server | same, or no compositor |
| Wayland | the one window whose title is a `Mark` | no such window, two of them, or the compositor lacks `ext-image-copy-capture` |

## Check it

    cargo test && cargo clippy --all-targets -- -D warnings && cargo fmt --check
    cargo run --example round_trip -- http://localhost:3000 zf_YOUR_KEY   # files one feedback under that key

## How an app plugs in

1. At start: `Feedback::new(Config::new(key, version, language, data_dir), wake)`. `wake` asks the toolkit for a
   repaint and may come from any thread. The unread count comes by itself.
2. Button pressed: take the picture first, then `open(picture)`. A toolkit that reads its own frame back uses
   `Picture::from_rgba`. Others use `capture_own_window(&window)`. On Wayland: set the title to `Mark::title()`,
   call `Mark::capture` from another thread, put the title back.
3. At each frame: draw `view()`. `view.note(words)` is the line under the text. Call `set_text` when the person
   typed, not at every frame. Lock the text box while `sending` is `Busy`: what is on its way does not change.
4. Microphone button, when `view().can_dictate`: `dictate(device)`, or `dictate_from(rate, channels)` for an app that already holds the
   microphone, during a call for instance: push the samples until `push` says false. Muting the call meanwhile
   is the app's to do: `view().mic` says when.
5. `send(Context { view, name, email, logs })`, `refresh(true)` when the answers are on screen, `reply(id, text)`.
   `close()` when the panel closes, `stop_dictation()` when the window is minimized or hidden.
6. A bundled Mac app needs `NSMicrophoneUsageDescription`: without it macOS ends the app at the first dictation.
