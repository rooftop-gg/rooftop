//! Screen share quality, the same in the native app and the browser: both read
//! `shared/screen-quality.json` (see `shared/screen-quality.ts`, tested on the same cases). The
//! streamer picks a size (480p to 1440p) and a frame rate (30 or 60); the picture leaves the
//! computer in simulcast layers, always at least two, which the media server only relays.

use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::OnceLock;

#[derive(Debug, Deserialize)]
struct Table {
    sizes: Vec<u32>,
    fps: Vec<u32>,
    #[serde(rename = "onlyFromSource")]
    only_from_source: Vec<u32>,
    #[serde(rename = "smallestLayerFps")]
    smallest_layer_fps: u32,
    ladder: BTreeMap<String, Vec<u32>>,
    kbps: BTreeMap<String, [u32; 2]>,
    #[serde(rename = "withoutEncoder")]
    without_encoder: WithoutEncoder,
    headroom: f64,
    default: Choice,
}

#[derive(Debug, Deserialize)]
struct WithoutEncoder {
    #[serde(rename = "maxFps")]
    max_fps: u32,
    layers: usize,
}

/// A size and frame rate the streamer picks (or that is recommended).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Choice {
    pub size: u32,
    pub fps: u32,
}

impl Choice {
    pub fn label(self) -> String {
        format!("{}p{}", self.size, self.fps)
    }
}

/// What the media server is asked for when a viewer holds the layer `height` of those announced
/// (smallest first): it names them LOW, MEDIUM, HIGH from the smallest up, and the top one is
/// always asked as HIGH. A height not announced (or nothing announced) asks the whole picture.
pub fn viewer_ask(layers: &[(u32, u32)], height: u32) -> &'static str {
    match layers.iter().position(|&(h, _)| h == height) {
        Some(rank) if rank + 1 < layers.len() => if rank == 0 { "low" } else { "medium" },
        _ => "high",
    }
}

/// How one's screen goes out: the size and frame rate, and whether it moves (a game keeps its
/// frames) or is mostly text (a whole screen, an editor: it keeps its letters).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenSend {
    pub choice: Choice,
    pub motion: bool,
    /// The streamer picked the frame rate: `motion` says what they want, nothing guesses over it.
    pub fps_picked: bool,
}

/// Whether one's screen keeps its frames first (`true`) or its letters: a frame rate the streamer
/// picks says it (30 « texte net », 60 « mouvement fluide »); not picked (0), what is shown guesses.
pub fn send_motion(picked_fps: u32, guessed: bool) -> bool {
    match picked_fps {
        30 => false,
        60 => true,
        _ => guessed,
    }
}

/// A frame rate as the streamer picks it, with what it keeps: (French, English).
pub fn fps_words(fps: u32) -> (String, String) {
    match fps {
        30 => ("30 images/s · texte net".into(), "30 fps · sharp text".into()),
        60 => ("60 images/s · mouvement fluide".into(), "60 fps · smooth motion".into()),
        _ => (format!("{fps} images/s"), format!("{fps} fps")),
    }
}

/// The picked size and frame rate (0: not picked, then `fallback`, the recommended one). A size
/// the source cannot fill (1440p from a smaller one) falls back too.
pub fn chosen(size: u32, fps: u32, source: u32, fallback: Choice) -> Choice {
    let offered = offered_sizes(source);
    let size = if size != 0 && offered.contains(&size) { size } else if offered.contains(&fallback.size) { fallback.size } else { offered.last().copied().unwrap_or(1080) };
    let fps = if fps_choices().contains(&fps) { fps } else { fallback.fps };
    Choice { size, fps }
}

/// One layer as it goes out: height, frame rate, and the most it may spend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Layer {
    pub height: u32,
    pub fps: u32,
    pub kbps: u32,
}

impl Layer {
    pub fn label(self) -> String {
        format!("{}p{}", self.height, self.fps)
    }
}

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../../shared/screen-quality.json"))
            .expect("shared/screen-quality.json")
    })
}

pub fn fps_choices() -> &'static [u32] {
    &table().fps
}

pub fn default_choice() -> Choice {
    table().default
}

/// The most a layer of this height may spend: its row, or the nearest smaller one.
pub fn layer_kbps(height: u32, fps: u32) -> u32 {
    let t = table();
    let mut rows: Vec<u32> = t.kbps.keys().filter_map(|k| k.parse().ok()).collect();
    rows.sort_unstable();
    let row = rows.iter().rev().find(|&&h| h <= height).or(rows.first()).copied().unwrap_or(0);
    t.kbps
        .get(&row.to_string())
        .map(|pair| pair[usize::from(fps > 30)])
        .unwrap_or(0)
}

/// The sizes a streamer may pick: 1440p only when the source is at least that tall (0: unknown).
pub fn offered_sizes(source: u32) -> Vec<u32> {
    let t = table();
    t.sizes
        .iter()
        .copied()
        .filter(|s| !t.only_from_source.contains(s) || source >= *s)
        .collect()
}

/// The layers that go out (smallest first). Without a hardware encoder: 30 images a second and
/// one layer (zero duplicate CPU encode tax). A source smaller than a layer sends it at its own height, never enlarged.
pub fn screen_layers(size: u32, fps: u32, encoder: bool, source: u32) -> Vec<Layer> {
    let t = table();
    let top = if encoder { fps } else { fps.min(t.without_encoder.max_fps) };
    let mut heights = t.ladder.get(&size.to_string()).cloned().unwrap_or_else(|| vec![360, size]);
    if !encoder && heights.len() > t.without_encoder.layers {
        heights = if t.without_encoder.layers <= 1 {
            vec![heights[heights.len() - 1]]
        } else {
            vec![heights[0], heights[heights.len() - 1]]
        };
    }
    let multi = heights.len() > 1;
    let mut layers: Vec<(u32, u32)> = heights
        .iter()
        .enumerate()
        .map(|(i, &h)| (h, if i == 0 && multi { top.min(t.smallest_layer_fps) } else { top }))
        .collect();
    if source > 0 {
        let over = layers.iter().find(|(h, _)| *h > source).copied();
        // A source between two heights goes out at its own height, once.
        layers.retain(|(h, _)| *h < source || (over.is_none() && *h == source));
        if let Some((_, f)) = over {
            layers.push((source, f));
        }
    }
    layers
        .into_iter()
        .map(|(height, fps)| Layer { height, fps, kbps: layer_kbps(height, fps) })
        .collect()
}

pub fn total_kbps(layers: &[Layer]) -> u32 {
    layers.iter().map(|l| l.kbps).sum()
}

/// « Recommandé »: the largest size, then frame rate, whose layers fit in the headroom of the
/// measured upload. Without a measure (0), the default; without an encoder, never 60.
pub fn recommend(upload_kbps: u32, encoder: bool, source: u32) -> Choice {
    let t = table();
    let mut fps: Vec<u32> = t
        .fps
        .iter()
        .copied()
        .filter(|&f| encoder || f <= t.without_encoder.max_fps)
        .collect();
    fps.sort_unstable_by(|a, b| b.cmp(a));
    if upload_kbps == 0 {
        let d = t.default;
        return Choice { size: d.size, fps: if fps.contains(&d.fps) { d.fps } else { fps[0] } };
    }
    let mut sizes = offered_sizes(source);
    sizes.sort_unstable_by(|a, b| b.cmp(a));
    for &size in &sizes {
        for &f in &fps {
            if total_kbps(&screen_layers(size, f, encoder, source)) as f64 <= upload_kbps as f64 * t.headroom {
                return Choice { size, fps: f };
            }
        }
    }
    Choice { size: t.sizes[0], fps: *fps.last().unwrap_or(&30) }
}

/// While streaming: the recommendation when the measured upload no longer holds the choice.
pub fn tighter(chosen: Choice, upload_kbps: u32, encoder: bool, source: u32) -> Option<Choice> {
    if upload_kbps == 0 {
        return None;
    }
    let fit = recommend(upload_kbps, encoder, source);
    let now = total_kbps(&screen_layers(chosen.size, chosen.fps, encoder, source));
    let better = total_kbps(&screen_layers(fit.size, fit.fps, encoder, source));
    (better < now).then_some(fit)
}

/// What a streamer announces it sends, as « 360p30,720p60 » (smallest first).
pub fn announce(layers: &[Layer]) -> String {
    layers.iter().map(|l| l.label()).collect::<Vec<_>>().join(",")
}

/// Reads an announcement back: `(height, fps)` per layer, nothing when it is not one.
pub fn read_layers(raw: &str) -> Vec<(u32, u32)> {
    if raw.len() > 40 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for part in raw.split(',') {
        let Some((h, f)) = part.split_once('p') else { return Vec::new() };
        let ok = (3..=4).contains(&h.len()) && f.len() == 2 && h.bytes().chain(f.bytes()).all(|b| b.is_ascii_digit());
        if !ok {
            return Vec::new();
        }
        out.push((h.parse().unwrap_or(0), f.parse().unwrap_or(0)));
    }
    if out.len() > 3 { Vec::new() } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../../../../shared/screen-quality.cases.json")).unwrap()
    }
    fn n(v: &Value, k: &str) -> u32 {
        v[k].as_u64().unwrap() as u32
    }

    #[test]
    fn layers_match_the_shared_cases() {
        for c in cases()["layers"].as_array().unwrap() {
            let got: Vec<String> = screen_layers(n(c, "size"), n(c, "fps"), c["encoder"].as_bool().unwrap(), n(c, "source"))
                .into_iter()
                .map(Layer::label)
                .collect();
            let want: Vec<String> = c["want"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
            assert_eq!(got, want, "{c}");
            let min_layers = if c["encoder"].as_bool().unwrap() { 2 } else { 1 };
            assert!(got.len() >= min_layers, "at least {min_layers} layer(s)");
        }
    }

    #[test]
    fn offered_sizes_match_the_shared_cases() {
        for c in cases()["offered"].as_array().unwrap() {
            let want: Vec<u32> = c["want"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u32).collect();
            assert_eq!(offered_sizes(n(c, "source")), want, "{c}");
        }
    }

    #[test]
    fn recommendation_matches_the_shared_cases() {
        for c in cases()["recommend"].as_array().unwrap() {
            let r = recommend(n(c, "uploadKbps"), c["encoder"].as_bool().unwrap(), n(c, "source"));
            assert_eq!(r.label(), c["want"].as_str().unwrap(), "{c}");
        }
        for c in cases()["tighter"].as_array().unwrap() {
            let chosen = Choice { size: n(c, "size"), fps: n(c, "fps") };
            let got = tighter(chosen, n(c, "uploadKbps"), c["encoder"].as_bool().unwrap(), n(c, "source")).map(Choice::label);
            assert_eq!(got.as_deref(), c["want"].as_str(), "{c}");
        }
    }

    #[test]
    fn a_viewer_holds_a_layer_by_its_rank_among_those_sent() {
        let three = [(360, 30), (720, 60), (1080, 60)];
        assert_eq!(viewer_ask(&three, 360), "low");
        assert_eq!(viewer_ask(&three, 720), "medium");
        assert_eq!(viewer_ask(&three, 1080), "high");
        let two = [(360, 30), (720, 60)];
        assert_eq!(viewer_ask(&two, 360), "low");
        assert_eq!(viewer_ask(&two, 720), "high", "the top one, whatever its name");
        assert_eq!(viewer_ask(&[], 0), "high", "nothing announced: the whole picture");
    }

    #[test]
    fn a_picked_size_holds_unless_the_source_cannot_fill_it() {
        let d = default_choice();
        assert_eq!(chosen(720, 30, 1080, d), Choice { size: 720, fps: 30 });
        assert_eq!(chosen(0, 0, 1080, d), d, "nothing picked: the recommended one");
        assert_eq!(chosen(1440, 60, 1080, d), Choice { size: d.size, fps: 60 }, "1440p needs a source that tall");
        assert_eq!(chosen(1440, 60, 2160, d), Choice { size: 1440, fps: 60 });
        assert_eq!(chosen(1080, 45, 1080, d).fps, d.fps, "only 30 or 60");
    }

    #[test]
    fn announcements_read_back_and_nothing_else_does() {
        let layers = screen_layers(1080, 60, true, 1080);
        assert_eq!(announce(&layers), "360p30,720p60,1080p60");
        assert_eq!(read_layers("360p30,720p60,1080p60"), vec![(360, 30), (720, 60), (1080, 60)]);
        assert!(read_layers("360p30,<b>").is_empty());
        assert!(read_layers("").is_empty());
        assert_eq!(total_kbps(&layers), 500 + 4000 + 8000);
    }

    #[test]
    fn a_picked_frame_rate_says_what_goes_first() {
        // 30 « texte net »: the letters first, even for a game.
        assert!(!send_motion(30, true));
        // 60 « mouvement fluide »: the frames first, even for a whole screen.
        assert!(send_motion(60, false));
        // Nothing picked: what is shown guesses.
        assert!(send_motion(0, true));
        assert!(!send_motion(0, false));
        assert_eq!(fps_words(30), ("30 images/s · texte net".to_string(), "30 fps · sharp text".to_string()));
        assert_eq!(fps_words(60), ("60 images/s · mouvement fluide".to_string(), "60 fps · smooth motion".to_string()));
    }
}
