//! Takes the sound of a Linux computer, or of one app, through PipeWire.

use std::{
    process::Stdio,
    sync::{Arc, atomic::{AtomicBool, AtomicU64, Ordering}},
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, process::{Child, Command}, sync::mpsc};

use crate::audio::FRAME_SAMPLES;
use super::{RoomFeed, ScreenAudioTarget, pipewire_links::sync_pipewire_exclude_rooftop_links};

/// Shown once when the sound cannot be taken: without it the share went on silent and nobody knew.
const LINUX_SOUND_TOOLS_MISSING: &str =
    "Le partage continue sans son : installe les outils PipeWire (paquet pipewire-bin, pipewire-audio ou pipewire-utils).";

/// Recorders that end without a sound before it is said.
const SILENT_ENDS: u32 = 3;

pub(super) async fn run(
    mut room: RoomFeed,
    target: ScreenAudioTarget,
    stop: Arc<AtomicBool>,
    on_sound_lost: Option<mpsc::UnboundedSender<String>>,
) {
    let mut lost = on_sound_lost;
    let mut say_lost = move |why: &str| {
        if let Some(tx) = lost.take() {
            rooftop_core::diag::log(format!("screen sound (linux) lost: {why}"));
            let _ = tx.send(LINUX_SOUND_TOOLS_MISSING.to_string());
        }
    };
    if let Some(tool) = missing_tool(std::env::var_os("PATH").as_deref()) {
        return say_lost(tool);
    }
    let mut silent_ends = 0;
    static CAPTURES: AtomicU64 = AtomicU64::new(1);
    let my_pid = std::process::id();
    let mut retry_ms: u64 = 250;
    while !stop.load(Ordering::Relaxed) {
        let node_name =
            format!("rooftop-screen-cap-{my_pid}-{}", CAPTURES.fetch_add(1, Ordering::Relaxed));
        // Non-PipeWire host: skip un-excluded monitor capture rather than echoing voices back.
        let Ok(mut recorder) = start_recorder(&node_name) else {
            return say_lost("pw-record does not start");
        };
        let linker = tokio::spawn(keep_linked(node_name, target.clone(), stop.clone()));
        let started = Instant::now();
        let heard = read(&mut recorder, &mut room, &stop).await;
        linker.abort();
        let _ = recorder.kill().await;
        silent_ends = if heard { 0 } else { silent_ends + 1 };
        if silent_ends == SILENT_ENDS && !stop.load(Ordering::Relaxed) {
            say_lost("pw-record ends without a sound");
        }
        if heard && started.elapsed() >= Duration::from_secs(5) {
            retry_ms = 250;
        }
        wait(&stop, retry_ms).await;
        retry_ms = (retry_ms * 2).min(2000);
    }
}

/// The first PipeWire command the capture needs that this computer does not have.
fn missing_tool(path: Option<&std::ffi::OsStr>) -> Option<&'static str> {
    let folders: Vec<_> = path.map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    ["pw-record", "pw-dump", "pw-link"]
        .into_iter()
        .find(|tool| !folders.iter().any(|folder| folder.join(tool).is_file()))
}

async fn wait(stop: &AtomicBool, ms: u64) {
    let until = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < until && !stop.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// A recorder connected to nothing: `keep_linked` chooses what it hears.
fn start_recorder(node_name: &str) -> std::io::Result<Child> {
    let props = format!(
        "{{ node.name = \"{node_name}\", node.autoconnect = false, media.role = Production }}"
    );
    Command::new("pw-record")
        .args(["-P", &props, "--raw", "--rate", "48000", "--channels", "2", "--format", "s16", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
}

/// Connects all non-Rooftop `Stream/Output/Audio` apps (games, browser, music) to our isolated
/// capture node and disconnects any stray auto-links (mic or Rooftop's own playback), again and
/// again for the apps that open later.
async fn keep_linked(node_name: String, target: ScreenAudioTarget, stop: Arc<AtomicBool>) {
    let my_pid = std::process::id();
    let mut rounds: u32 = 0;
    while !stop.load(Ordering::Relaxed) {
        let (node_name, target) = (node_name.clone(), target.clone());
        let _ = tokio::task::spawn_blocking(move || {
            sync_pipewire_exclude_rooftop_links(&node_name, my_pid, &target);
        })
        .await;
        // Twice quickly to catch PipeWire node startup, then low-overhead 2500 ms polling to
        // avoid spawning pw-dump every 600 ms while gaming.
        wait(&stop, if rounds < 2 { 500 } else { 2500 }).await;
        rounds = rounds.saturating_add(1);
    }
}

/// Sends what the recorder hears until it ends. True when it heard something.
async fn read(recorder: &mut Child, room: &mut RoomFeed, stop: &AtomicBool) -> bool {
    let Some(stdout) = recorder.stdout.as_mut() else {
        return false;
    };
    room.clear();
    let mut heard = false;
    let mut chunk = [0u8; FRAME_SAMPLES * 4];
    let mut bytes = Vec::with_capacity(chunk.len() * 2);
    let mut sound = Vec::with_capacity(chunk.len());
    while !stop.load(Ordering::Relaxed) {
        match tokio::time::timeout(Duration::from_millis(80), stdout.read(&mut chunk)).await {
            Err(_) => continue,
            Ok(Ok(0)) | Ok(Err(_)) => break,
            Ok(Ok(n)) => bytes.extend_from_slice(&chunk[..n]),
        }
        heard = true;
        let whole = bytes.len() - bytes.len() % 2;
        sound.clear();
        sound.extend(bytes[..whole].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
        bytes.drain(..whole);
        room.push(&sound).await;
    }
    heard
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_computer_without_the_sound_tools_is_recognised() {
        let folder = std::env::temp_dir().join(format!("rooftop-tools-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = std::env::join_paths([std::path::Path::new("/nowhere"), &folder]).unwrap();
        assert_eq!(missing_tool(None), Some("pw-record"));
        std::fs::write(folder.join("pw-record"), "").unwrap();
        std::fs::write(folder.join("pw-dump"), "").unwrap();
        assert_eq!(missing_tool(Some(&path)), Some("pw-link"));
        std::fs::write(folder.join("pw-link"), "").unwrap();
        assert_eq!(missing_tool(Some(&path)), None);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
