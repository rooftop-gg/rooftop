//! On Linux, finds the apps that play sound and links them to the shared screen.

#[cfg(any(any(target_os = "linux", test), target_os = "linux"))]
use std::collections::HashSet;

#[cfg(target_os = "linux")]
use super::ScreenAudioTarget;

/// An active non-Rooftop desktop audio playback application discovered via PipeWire.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PipeWireAudioApp {
    pub name: String,
    pub pid: Option<u32>,
    /// The program playing: its command line when PipeWire gives its process, else the binary name.
    pub program: String,
    /// Installed by Steam or run through Proton (see `program_is_game`).
    pub is_game: bool,
}

/// Steam and Proton helpers that play sound without being the game.
#[cfg(any(target_os = "linux", test))]
const NOT_THE_GAME: &[&str] = &["steamwebhelper", "steam.sh", "/steam ", "gameoverlayui"];

/// A program inside a Steam library (`steamapps`) or run through Proton (`compatdata`, `proton`).
#[cfg(any(target_os = "linux", test))]
fn program_is_game(program: &str) -> bool {
    let p = program.to_ascii_lowercase();
    if NOT_THE_GAME.iter().any(|h| p.contains(h)) {
        return false;
    }
    p.contains("steamapps") || p.contains("compatdata") || p.contains("/proton")
}

/// Parse active non-Rooftop desktop playback applications from `pw-dump` JSON.
#[cfg(any(target_os = "linux", test))]
fn parse_pipewire_audio_apps(pw_dump_json: &str, my_pid: u32) -> Vec<PipeWireAudioApp> {
    let Ok(objs) = serde_json::from_str::<Vec<serde_json::Value>>(pw_dump_json) else {
        return Vec::new();
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut apps: Vec<PipeWireAudioApp> = Vec::new();
    for o in &objs {
        let Some(props) = o.get("info").and_then(|i| i.get("props")) else {
            continue;
        };
        let media_class = props
            .get("media.class")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if media_class != "Stream/Output/Audio" {
            continue;
        }
        let stream_pid = props
            .get("application.process.id")
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
        let node_name = props.get("node.name").and_then(|v| v.as_str()).unwrap_or("");
        let app_name = props
            .get("application.name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let node_desc = props
            .get("node.description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let proc_bin = props
            .get("application.process.binary")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let is_rooftop = stream_pid == Some(my_pid as u64)
            || node_name.to_ascii_lowercase().contains("rooftop")
            || app_name.to_ascii_lowercase().contains("rooftop")
            || proc_bin.to_ascii_lowercase().contains("rooftop");
        if is_rooftop {
            continue;
        }
        let label = [app_name, node_desc, node_name, proc_bin]
            .into_iter()
            .map(str::trim)
            .find(|s| !s.is_empty())
            .unwrap_or("");
        if label.is_empty() {
            continue;
        }
        let key = label.to_ascii_lowercase();
        if seen.insert(key) {
            apps.push(PipeWireAudioApp {
                name: label.to_string(),
                pid: stream_pid.and_then(|p| u32::try_from(p).ok()),
                program: proc_bin.to_string(),
                is_game: program_is_game(proc_bin),
            });
        }
    }
    apps.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
    apps
}

/// List currently active non-Rooftop audio playback applications (Linux PipeWire).
/// Returns an empty list on platforms without PipeWire.
pub fn list_pipewire_audio_apps() -> Vec<PipeWireAudioApp> {
    #[cfg(target_os = "linux")]
    {
        let Ok(out) = std::process::Command::new("pw-dump").output() else {
            return Vec::new();
        };
        if !out.status.success() {
            return Vec::new();
        }
        let Ok(json) = std::str::from_utf8(&out.stdout) else {
            return Vec::new();
        };
        let mut apps = parse_pipewire_audio_apps(json, std::process::id());
        // The binary name alone rarely says Steam: the command line of the process does
        // (`…/steamapps/common/Hades II/Hades2.exe` under Proton).
        for app in &mut apps {
            let Some(pid) = app.pid else { continue };
            if let Ok(raw) = std::fs::read(format!("/proc/{pid}/cmdline")) {
                let cmdline = String::from_utf8_lossy(&raw).replace('\0', " ");
                if !cmdline.trim().is_empty() {
                    app.program = cmdline.trim().to_string();
                    app.is_game = program_is_game(&app.program);
                }
            }
        }
        apps
    }
    #[cfg(not(target_os = "linux"))]
    {
        Vec::new()
    }
}

/// Pure PipeWire graph planner for Linux zero-echo screen audio: selects all `Stream/Output/Audio`
/// output ports whose owner is NOT Rooftop (by PID or node/app/binary name), computes missing links
/// to our isolated `pw-record` capture node's `input_FL`/`input_FR`, and flags any stray unwanted links.
#[cfg(any(target_os = "linux", test))]
fn plan_pipewire_exclude_rooftop_links(
    pw_dump_json: &str,
    capture_node_name: &str,
    my_pid: u32,
    only_pids: Option<&HashSet<u64>>,
    only_name: Option<&str>,
) -> (Vec<(u64, u64)>, Vec<(u64, u64)>) {
    let Ok(objs) = serde_json::from_str::<Vec<serde_json::Value>>(pw_dump_json) else {
        return (Vec::new(), Vec::new());
    };
    let mut cap_node_id: Option<u64> = None;
    let mut allowed_src_nodes: HashSet<u64> = HashSet::new();
    let wanted_name_lower = only_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    for o in &objs {
        let Some(id) = o.get("id").and_then(|v| v.as_u64()) else {
            continue;
        };
        let Some(props) = o.get("info").and_then(|i| i.get("props")) else {
            continue;
        };
        let node_name = props
            .get("node.name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if node_name == capture_node_name {
            cap_node_id = Some(id);
            continue;
        }
        let media_class = props
            .get("media.class")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if media_class != "Stream/Output/Audio" {
            continue;
        }
        let stream_pid = props
            .get("application.process.id")
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
        let pid_matches = stream_pid == Some(my_pid as u64);
        let app_name = props
            .get("application.name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let node_desc = props
            .get("node.description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let proc_bin = props
            .get("application.process.binary")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let is_rooftop = pid_matches
            || node_name.to_ascii_lowercase().contains("rooftop")
            || app_name.to_ascii_lowercase().contains("rooftop")
            || proc_bin.to_ascii_lowercase().contains("rooftop");
        let name_matches = wanted_name_lower.as_deref().is_some_and(|want| {
            [app_name, node_desc, node_name, proc_bin].into_iter().any(|cand| {
                let cl = cand.trim().to_ascii_lowercase();
                !cl.is_empty() && cl == want
            })
        });
        let pid_wanted = only_pids.is_some_and(|pids| stream_pid.is_some_and(|p| pids.contains(&p)));
        let wanted = if only_pids.is_none() && wanted_name_lower.is_none() {
            true
        } else {
            pid_wanted || name_matches
        };
        if !is_rooftop && wanted {
            allowed_src_nodes.insert(id);
        }
    }

    let Some(cap_nid) = cap_node_id else {
        return (Vec::new(), Vec::new());
    };

    let mut cap_fl: Option<u64> = None;
    let mut cap_fr: Option<u64> = None;
    let mut cap_in_ports: HashSet<u64> = HashSet::new();
    let mut desired_links: HashSet<(u64, u64)> = HashSet::new();
    let mut src_ports: Vec<(u64, String)> = Vec::new();

    for o in &objs {
        if o.get("type").and_then(|v| v.as_str()) != Some("PipeWire:Interface:Port") {
            continue;
        }
        let Some(pid) = o.get("id").and_then(|v| v.as_u64()) else {
            continue;
        };
        let Some(props) = o.get("info").and_then(|i| i.get("props")) else {
            continue;
        };
        let nid = props
            .get("node.id")
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
            .unwrap_or(0);
        let dir = props
            .get("port.direction")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let ch = props
            .get("audio.channel")
            .or_else(|| props.get("port.name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_uppercase();
        if nid == cap_nid && dir == "in" {
            cap_in_ports.insert(pid);
            if ch.contains("FL") {
                cap_fl = Some(pid);
            } else if ch.contains("FR") {
                cap_fr = Some(pid);
            }
        } else if allowed_src_nodes.contains(&nid) && dir == "out" {
            src_ports.push((pid, ch));
        }
    }

    for (src_pid, ch) in src_ports {
        if ch.contains("FL") {
            if let Some(dst) = cap_fl {
                desired_links.insert((src_pid, dst));
            }
        } else if ch.contains("FR") {
            if let Some(dst) = cap_fr {
                desired_links.insert((src_pid, dst));
            }
        } else {
            if let Some(dst) = cap_fl {
                desired_links.insert((src_pid, dst));
            }
            if let Some(dst) = cap_fr {
                desired_links.insert((src_pid, dst));
            }
        }
    }

    let mut existing_to_cap: HashSet<(u64, u64)> = HashSet::new();
    for o in &objs {
        if o.get("type").and_then(|v| v.as_str()) != Some("PipeWire:Interface:Link") {
            continue;
        }
        let Some(info) = o.get("info") else {
            continue;
        };
        let in_port = info.get("input-port-id").and_then(|v| v.as_u64()).unwrap_or(0);
        let out_port = info.get("output-port-id").and_then(|v| v.as_u64()).unwrap_or(0);
        if cap_in_ports.contains(&in_port) && out_port != 0 {
            existing_to_cap.insert((out_port, in_port));
        }
    }

    let to_add: Vec<(u64, u64)> = desired_links
        .difference(&existing_to_cap)
        .copied()
        .collect();
    let to_remove: Vec<(u64, u64)> = existing_to_cap
        .difference(&desired_links)
        .copied()
        .collect();
    (to_add, to_remove)
}

/// `root` and every process below it, from `(pid, parent pid)` pairs: a browser plays sound from a
/// child process, not from the one that owns the window.
#[cfg(any(target_os = "linux", test))]
fn process_tree(root: u64, parents: &[(u64, u64)]) -> HashSet<u64> {
    let mut tree = HashSet::from([root]);
    loop {
        let before = tree.len();
        for &(pid, ppid) in parents {
            if tree.contains(&ppid) {
                tree.insert(pid);
            }
        }
        if tree.len() == before {
            return tree;
        }
    }
}

#[cfg(target_os = "linux")]
fn linux_process_parents() -> Vec<(u64, u64)> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.flatten()
        .filter_map(|e| e.file_name().to_str()?.parse::<u64>().ok())
        .filter_map(|pid| {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            // `pid (comm) state ppid ...`: comm may hold spaces or parentheses, so cut at the last `)`.
            let rest = &stat[stat.rfind(')')? + 1..];
            let ppid = rest.split_whitespace().nth(1)?.parse().ok()?;
            Some((pid, ppid))
        })
        .collect()
}

#[cfg(target_os = "linux")]
pub(super) fn sync_pipewire_exclude_rooftop_links(
    capture_node_name: &str,
    my_pid: u32,
    target: &ScreenAudioTarget,
) {
    let Ok(out) = std::process::Command::new("pw-dump").output() else {
        return;
    };
    if !out.status.success() {
        return;
    }
    let Ok(json) = std::str::from_utf8(&out.stdout) else {
        return;
    };
    let (only_pids, only_name): (Option<HashSet<u64>>, Option<&str>) = match target {
        ScreenAudioTarget::System => (None, None),
        ScreenAudioTarget::App(pid) => (
            Some(process_tree(*pid as u64, &linux_process_parents())),
            None,
        ),
        ScreenAudioTarget::NamedApp { name, pid } => (
            pid.map(|p| process_tree(p as u64, &linux_process_parents())),
            Some(name.as_str()),
        ),
    };
    let (to_add, to_remove) = plan_pipewire_exclude_rooftop_links(
        json,
        capture_node_name,
        my_pid,
        only_pids.as_ref(),
        only_name,
    );
    for (src, dst) in to_remove {
        let _ = std::process::Command::new("pw-link")
            .args(["-d", &src.to_string(), &dst.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    for (src, dst) in to_add {
        let _ = std::process::Command::new("pw-link")
            .args([&src.to_string(), &dst.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn pipewire_planner_links_games_and_excludes_rooftop_playback() {
        let dump = r#"[
            {"id":106,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","node.name":"alsa_playback.rooftop","application.name":"PipeWire ALSA [rooftop]"}}},
            {"id":192,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","node.name":"World of Warcraft","application.name":"World of Warcraft"}}},
            {"id":200,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Input/Audio","node.name":"rooftop-screen-cap-99-1"}}},
            {"id":90,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":106,"port.direction":"out","audio.channel":"FL"}}},
            {"id":91,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":106,"port.direction":"out","audio.channel":"FR"}}},
            {"id":95,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":192,"port.direction":"out","audio.channel":"FL"}}},
            {"id":96,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":192,"port.direction":"out","audio.channel":"FR"}}},
            {"id":201,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":200,"port.direction":"in","audio.channel":"FL"}}},
            {"id":202,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":200,"port.direction":"in","audio.channel":"FR"}}},
            {"id":500,"type":"PipeWire:Interface:Link","info":{"output-port-id":90,"input-port-id":201}}
        ]"#;
        let (to_add, to_remove) =
            plan_pipewire_exclude_rooftop_links(dump, "rooftop-screen-cap-99-1", 99, None, None);
        assert!(to_add.contains(&(95, 201)));
        assert!(to_add.contains(&(96, 202)));
        assert!(!to_add.iter().any(|&(s, _)| s == 90 || s == 91));
        assert_eq!(to_remove, vec![(90, 201)]);
    }

    #[test]
    fn pipewire_planner_keeps_only_the_shared_app_tree() {
        let dump = r#"[
            {"id":192,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","node.name":"game","application.process.id":4000}}},
            {"id":193,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","node.name":"spotify","application.process.id":"5000"}}},
            {"id":194,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","node.name":"browser audio","application.process.id":4100}}},
            {"id":200,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Input/Audio","node.name":"cap"}}},
            {"id":95,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":192,"port.direction":"out","audio.channel":"FL"}}},
            {"id":97,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":193,"port.direction":"out","audio.channel":"FL"}}},
            {"id":98,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":194,"port.direction":"out","audio.channel":"FL"}}},
            {"id":201,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":200,"port.direction":"in","audio.channel":"FL"}}},
            {"id":501,"type":"PipeWire:Interface:Link","info":{"output-port-id":97,"input-port-id":201}}
        ]"#;
        let tree = process_tree(4000, &[(4100, 4000), (4200, 4100), (5000, 1), (1, 0)]);
        assert_eq!(tree, HashSet::from([4000, 4100, 4200]));
        let (to_add, to_remove) =
            plan_pipewire_exclude_rooftop_links(dump, "cap", 99, Some(&tree), None);
        assert!(to_add.contains(&(95, 201)), "the window's own process is heard");
        assert!(to_add.contains(&(98, 201)), "its child audio process is heard");
        assert!(!to_add.iter().any(|&(s, _)| s == 97), "other apps stay out");
        assert_eq!(to_remove, vec![(97, 201)], "a stray link from another app is cut");
    }

    #[test]
    fn pipewire_named_app_matches_wine_proton_without_pid_and_lists_apps() {
        let dump = r#"[
            {"id":130,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","application.name":"PipeWire ALSA [rooftop]","node.name":"alsa_playback.rooftop"}}},
            {"id":139,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","application.name":"World of Warcraft","node.name":"World of Warcraft","node.description":"World of Warcraft"}}},
            {"id":140,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Stream/Output/Audio","application.process.id":"5000","application.name":"Spotify","node.name":"spotify"}}},
            {"id":200,"type":"PipeWire:Interface:Node","info":{"props":{"node.name":"cap"}}},
            {"id":95,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":139,"port.direction":"out","audio.channel":"FL"}}},
            {"id":96,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":139,"port.direction":"out","audio.channel":"FR"}}},
            {"id":97,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":140,"port.direction":"out","audio.channel":"FL"}}},
            {"id":201,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":200,"port.direction":"in","audio.channel":"FL"}}},
            {"id":202,"type":"PipeWire:Interface:Port","info":{"props":{"node.id":200,"port.direction":"in","audio.channel":"FR"}}}
        ]"#;
        let apps = parse_pipewire_audio_apps(dump, 99);
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].name, "Spotify");
        assert_eq!(apps[0].pid, Some(5000));
        assert_eq!(apps[1].name, "World of Warcraft");
        assert_eq!(apps[1].pid, None);
        assert!(!apps[0].is_game && !apps[1].is_game, "no Steam folder in sight");

        let (to_add, to_remove) =
            plan_pipewire_exclude_rooftop_links(dump, "cap", 99, None, Some("World of Warcraft"));
        assert!(to_add.contains(&(95, 201)));
        assert!(to_add.contains(&(96, 202)));
        assert!(!to_add.iter().any(|&(s, _)| s == 97));
        assert!(to_remove.is_empty());
    }

    #[test]
    fn a_game_is_a_program_in_a_steam_library_or_run_through_proton() {
        assert!(program_is_game(
            "/home/lea/.local/share/Steam/steamapps/common/Proton 9.0/files/bin/wine64-preloader Z:\\home\\lea\\.local\\share\\Steam\\steamapps\\common\\Hades II\\Ship\\Hades2.exe"
        ));
        assert!(program_is_game("/mnt/games/SteamLibrary/steamapps/common/Factorio/bin/x64/factorio"));
        assert!(program_is_game("wine Z:\\home\\lea\\.steam\\steam\\steamapps\\compatdata\\1145350\\pfx\\game.exe"));
        assert!(!program_is_game("/home/lea/.local/share/Steam/ubuntu12_64/steamwebhelper --type=renderer"));
        assert!(!program_is_game("/usr/lib/firefox/firefox"));
        assert!(!program_is_game("spotify"));
        assert!(!program_is_game(""));
    }
}
