//! Canonical Native Desktop feature registry checked against `shared/parity.json`.
//!
//! Adding or removing a user-facing surface in the Native desktop app must keep this registry
//! synchronized with `shared/parity.json` (enforced by both `cargo test` and `bun test`).

/// Stable feature IDs implemented in the Native Rust desktop client (`native/src/`).
#[cfg(test)]
pub const NATIVE_PARITY_FEATURES: &[&str] = &[
    "home.presence_rail",
    "home.hero",
    "home.quick_launch_visibility",
    "home.room_feed",
    "dock.mic",
    "dock.headphone",
    "dock.camera",
    "dock.screen_share",
    "dock.soundbox",
    "dock.wizz",
    "dock.tools",
    "dock.leave",
    "dock.voice_timer",
    "room.camera_fullscreen",
    "room.camera_resolution",
    "room.private_settings",
    "room.invite_link",
    "room.watch_together",
    "room.radio",
    "room.recorder",
    "room.video_clip",
    "room.lobby_guide",
    "statusbar.feedback",
    "statusbar.whats_new",
    "statusbar.version",
    "chrome.voice_return_banner",
    "dm.bubbles",
    "dm.info_panel",
    "media.animated_gif_webp",
    "chat.translate",
    "chat.pins_panel",
    "chat.text_style",
    "rail.discover",
    "rail.loot",
    "rail.folders",
    "space.server_card",
    "space.events",
    "appearance.ambiances",
];

#[cfg(test)]
mod tests {
    use super::NATIVE_PARITY_FEATURES;
    use serde::Deserialize;
    use std::collections::BTreeSet;

    #[derive(Deserialize)]
    struct ParityManifest {
        features: Vec<ParityEntry>,
    }

    #[derive(Deserialize)]
    struct ParityEntry {
        id: String,
        web: bool,
        native: bool,
        ios: bool,
        android: bool,
        reason: Option<String>,
        owner: Option<String>,
        expires: Option<String>,
    }

    fn is_iso_date(s: &str) -> bool {
        let b = s.as_bytes();
        b.len() == 10
            && b[4] == b'-'
            && b[7] == b'-'
            && b[0..4].iter().all(|c| c.is_ascii_digit())
            && b[5..7].iter().all(|c| c.is_ascii_digit())
            && b[8..10].iter().all(|c| c.is_ascii_digit())
    }

    #[test]
    fn native_feature_registry_matches_shared_parity_manifest() {
        let raw = include_str!("../../../shared/parity.json");
        let manifest: ParityManifest =
            serde_json::from_str(raw).expect("shared/parity.json must parse as valid JSON");
        assert!(
            !manifest.features.is_empty(),
            "shared/parity.json must declare features"
        );

        let mut declared_native = BTreeSet::new();
        let mut seen_ids = BTreeSet::new();
        for f in &manifest.features {
            assert!(
                seen_ids.insert(f.id.clone()),
                "duplicate feature id in shared/parity.json: {}",
                f.id
            );
            let asymmetric =
                f.web != f.native || f.web != f.ios || f.web != f.android || f.native != f.ios;
            if asymmetric {
                let reason = f.reason.as_deref().unwrap_or("").trim();
                let owner = f.owner.as_deref().unwrap_or("").trim();
                let expires = f.expires.as_deref().unwrap_or("").trim();
                assert!(
                    !reason.is_empty(),
                    "asymmetric parity entry `{}` must declare a non-empty reason",
                    f.id
                );
                assert!(
                    !owner.is_empty(),
                    "asymmetric parity entry `{}` must declare an owner",
                    f.id
                );
                assert!(
                    is_iso_date(expires),
                    "asymmetric parity entry `{}` must declare expires as YYYY-MM-DD (got `{}`)",
                    f.id,
                    expires
                );
            }
            if f.native {
                declared_native.insert(f.id.as_str());
            }
        }

        let mut registered_native = BTreeSet::new();
        for &id in NATIVE_PARITY_FEATURES {
            assert!(
                registered_native.insert(id),
                "duplicate id in NATIVE_PARITY_FEATURES: {id}"
            );
        }

        let missing_in_native: Vec<&str> = declared_native
            .difference(&registered_native)
            .copied()
            .collect();
        let extra_in_native: Vec<&str> = registered_native
            .difference(&declared_native)
            .copied()
            .collect();
        assert!(
            missing_in_native.is_empty() && extra_in_native.is_empty(),
            "Native parity drift vs shared/parity.json! missing_in_native={missing_in_native:?}, extra_in_native={extra_in_native:?}"
        );
    }

    /// The function declared at line `from`, whole, and the line it ends on.
    fn body_at(lines: &[&str], from: usize) -> (String, usize) {
        // Collect body lines by tracking brace nesting starting at the opening `{`,
        // ignoring braces inside string/char literals and `//` line comments.
        let mut depth = 0i32;
        let mut opened = false;
        let mut k = from;
        let mut body = String::new();
        while k < lines.len() {
            let l = lines[k];
            body.push_str(l);
            body.push('\n');
            let chars: Vec<char> = l.chars().collect();
            let mut c = 0usize;
            let mut in_str = false;
            let mut esc = false;
            while c < chars.len() {
                let ch = chars[c];
                if in_str {
                    if esc {
                        esc = false;
                    } else if ch == '\\' {
                        esc = true;
                    } else if ch == '"' {
                        in_str = false;
                    }
                    c += 1;
                    continue;
                }
                if ch == '/' && c + 1 < chars.len() && chars[c + 1] == '/' {
                    break;
                }
                if ch == '"' {
                    in_str = true;
                    c += 1;
                    continue;
                }
                if ch == '\'' && c + 2 < chars.len() {
                    if chars[c + 1] == '\\' && c + 3 < chars.len() && chars[c + 3] == '\'' {
                        c += 4;
                        continue;
                    } else if chars[c + 2] == '\'' {
                        c += 3;
                        continue;
                    }
                }
                if ch == '{' {
                    depth += 1;
                    opened = true;
                } else if ch == '}' {
                    depth -= 1;
                }
                c += 1;
            }
            if opened && depth <= 0 {
                break;
            }
            k += 1;
        }
        (body, k)
    }

    fn scan_untagged_loopback_tests(rel_path: &str, src: &str) -> (usize, Vec<String>) {
        // Needles identifying tests that open loopback TCP/UDP sockets or WebRTC ICE PeerConnections,
        // which fail under zero-network CI sandboxes unless prefixed with `net_loopback_`.
        const LOOPBACK_NEEDLES: &[&str] = &[
            "TcpListener::bind",
            "UdpSocket::bind",
            "create_peer_connection(",
            "LocalFile::lend(",
        ];
        let lines: Vec<&str> = src.lines().collect();
        // A helper of the file that opens one counts as the socket itself: `desk()` hid two tests from this
        // scan, and the release stopped on them.
        let mut needles: Vec<String> = LOOPBACK_NEEDLES.iter().map(|n| n.to_string()).collect();
        for (at, line) in lines.iter().enumerate() {
            let Some(after_fn) = line.strip_prefix("fn ").or_else(|| line.strip_prefix("async fn ")) else {
                continue;
            };
            let name: String = after_fn.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            let tested = lines[..at].iter().rev().take_while(|l| l.starts_with('#') || l.starts_with("//"));
            if tested.into_iter().any(|l| l.contains("test")) {
                continue;
            }
            let (body, _) = body_at(&lines, at);
            if LOOPBACK_NEEDLES.iter().any(|needle| body.contains(needle)) {
                needles.push(format!(" {name}("));
            }
        }
        let mut tagged_count = 0usize;
        let mut violations = Vec::new();
        let mut i = 0usize;
        while i < lines.len() {
            let trimmed = lines[i].trim();
            let is_test_attr = trimmed == "#[test]"
                || trimmed.starts_with("#[tokio::test")
                || trimmed.starts_with("#[gpui::test");
            if !is_test_attr {
                i += 1;
                continue;
            }
            // Advance past any additional attributes/comments to the `fn` declaration.
            let mut j = i + 1;
            while j < lines.len() {
                let t = lines[j].trim();
                if t.is_empty() || t.starts_with('#') || t.starts_with("//") {
                    j += 1;
                } else {
                    break;
                }
            }
            if j >= lines.len() {
                break;
            }
            let fn_line = lines[j].trim();
            let rest = fn_line
                .strip_prefix("async fn ")
                .or_else(|| fn_line.strip_prefix("fn "))
                .or_else(|| fn_line.strip_prefix("pub async fn "))
                .or_else(|| fn_line.strip_prefix("pub fn "));
            let Some(after_fn) = rest else {
                i = j + 1;
                continue;
            };
            let fn_name: String = after_fn
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            let (body, k) = body_at(&lines, j);
            let matched = needles.iter().find(|needle| body.contains(needle.as_str()));
            if fn_name.starts_with("net_loopback_") {
                tagged_count += 1;
            } else if let Some(needle) = matched {
                violations.push(format!(
                    "{rel_path}:{} test `{fn_name}` uses `{needle}` without the `net_loopback_` prefix",
                    j + 1
                ));
            }
            i = k + 1;
        }
        (tagged_count, violations)
    }

    fn collect_rs_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                collect_rs_files(&p, out);
            } else if p.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(p);
            }
        }
    }

    #[test]
    fn loopback_network_tests_require_sandbox_skip_prefix() {
        // Verify the scanner catches untagged loopback tests (even with braces in strings) and accepts tagged ones.
        let (_, bad) = scan_untagged_loopback_tests(
            "synthetic.rs",
            "#[tokio::test]\nasync fn my_http_test() {\n    let _s = \"}\";\n    let _ = TcpListener::bind(\"127.0.0.1:0\").await;\n}\n",
        );
        assert_eq!(bad.len(), 1, "scanner must flag untagged TcpListener::bind tests");
        let (_, hidden) = scan_untagged_loopback_tests(
            "synthetic.rs",
            "fn desk() -> u16 {\n    TcpListener::bind(\"127.0.0.1:0\").unwrap();\n    1\n}\n\n#[test]\nfn asks_the_desk() {\n    let port = desk();\n}\n",
        );
        assert_eq!(hidden.len(), 1, "a socket opened by a helper is one too");
        let (ok_cnt, ok_bad) = scan_untagged_loopback_tests(
            "synthetic.rs",
            "#[test]\nfn net_loopback_ok_test() {\n    let _ = UdpSocket::bind(\"127.0.0.1:0\");\n}\n",
        );
        assert_eq!(ok_cnt, 1);
        assert!(ok_bad.is_empty());

        let manifest_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let src_root = manifest_root.join("src");
        let crates_root = manifest_root.join("crates");
        let mut files = Vec::new();
        collect_rs_files(&src_root, &mut files);
        if crates_root.is_dir() {
            collect_rs_files(&crates_root, &mut files);
        }
        files.sort();

        let mut total_tagged = 0usize;
        let mut all_violations = Vec::new();
        for path in files {
            if path.file_name().and_then(|n| n.to_str()) == Some("parity.rs") {
                continue;
            }
            let rel = path
                .strip_prefix(manifest_root)
                .unwrap_or(&path)
                .display()
                .to_string();
            let content = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("failed reading {rel}: {e}"));
            let (tagged, violations) = scan_untagged_loopback_tests(&rel, &content);
            total_tagged += tagged;
            all_violations.extend(violations);
        }

        assert!(
            total_tagged >= 5,
            "expected >= 5 `net_loopback_` tagged tests in clients/desktop/src, found {total_tagged}"
        );
        assert!(
            all_violations.is_empty(),
            "Loopback network tests must start with `net_loopback_` so zero-network CI sandboxes skip them via `--skip net_loopback_`:\n{}",
            all_violations.join("\n")
        );
    }
}
