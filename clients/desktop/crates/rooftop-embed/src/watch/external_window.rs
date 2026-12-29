//! The browsers installed on this computer, and the player opened in a window of one of them.

#[cfg(target_os = "windows")]
use std::path::PathBuf;
#[cfg(any(target_os = "linux", target_os = "windows"))]
use std::{collections::HashSet, path::Path};

#[cfg(target_os = "linux")]
const CHROMIUM_BINS: &[&str] = &[
    "brave-origin",
    "brave-browser",
    "brave",
    "chromium",
    "chromium-browser",
    "google-chrome-stable",
    "google-chrome",
    "vivaldi",
    "microsoft-edge",
];

#[cfg(target_os = "windows")]
const WINDOWS_PATH_BINS: &[&str] = &[
    "msedge.exe",
    "chrome.exe",
    "brave.exe",
    "chromium.exe",
    "vivaldi.exe",
];

#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn find_chromium_binaries() -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::<String>::new();
    let mut push_cand = |p: &Path| {
        if !p.is_file() {
            return;
        }
        let s = p.to_string_lossy().into_owned();
        #[cfg(target_os = "windows")]
        let key = s.to_ascii_lowercase();
        #[cfg(not(target_os = "windows"))]
        let key = s.clone();
        if seen.insert(key) {
            out.push(s);
        }
    };

    if let Ok(custom) = std::env::var("ROOFTOP_WATCH_BROWSER") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            push_cand(Path::new(trimmed));
        }
    }

    #[cfg(target_os = "windows")]
    {
        let pf86 = std::env::var_os("PROGRAMFILES(X86)")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)"));
        let pf = std::env::var_os("PROGRAMFILES")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .or_else(dirs::cache_dir);

        let rels: &[&str] = &[
            r"Microsoft\Edge\Application\msedge.exe",
            r"Google\Chrome\Application\chrome.exe",
            r"BraveSoftware\Brave-Browser\Application\brave.exe",
            r"Vivaldi\Application\vivaldi.exe",
        ];
        for rel in rels {
            push_cand(&pf86.join(rel));
            push_cand(&pf.join(rel));
            if let Some(loc) = local.as_ref() {
                push_cand(&loc.join(rel));
            }
        }
        if let Some(path_var) = std::env::var_os("PATH") {
            for bin in WINDOWS_PATH_BINS {
                for dir in std::env::split_paths(&path_var) {
                    push_cand(&dir.join(bin));
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(path_var) = std::env::var_os("PATH") {
            for bin in CHROMIUM_BINS {
                for dir in std::env::split_paths(&path_var) {
                    push_cand(&dir.join(bin));
                }
            }
        }
    }

    out
}

/// Sanitizes a browser binary path into a short profile directory suffix (`msedge`, `chrome`, `brave`)
/// so candidate fallback never mixes incompatible browser profile schemas.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub fn browser_profile_tag(bin: &str) -> String {
    let fname = bin.rsplit(['/', '\\']).next().unwrap_or(bin);
    let stem = fname
        .strip_suffix(".exe")
        .or_else(|| fname.strip_suffix(".EXE"))
        .unwrap_or(fname);
    let clean: String = stem
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .map(|c| c.to_ascii_lowercase())
        .take(24)
        .collect();
    if clean.is_empty() {
        "chromium".to_string()
    } else {
        clean
    }
}

/// Launches the synced loopback player in a dedicated chromeless app-mode browser window
/// (fallback whenever the integrated WebView cannot start or when popped out).
/// Strictly uses normal interactive browser flags (never `--remote-debugging-port` or `--headless`)
/// so `navigator.webdriver` stays false and YouTube SABR playback never drops at 44 s.
pub fn launch_synced_player_window(url: &str) -> bool {
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        for bin in find_chromium_binaries() {
            let mut cmd = std::process::Command::new(&bin);
            cmd.args([
                &format!("--app={url}"),
                "--autoplay-policy=no-user-gesture-required",
                "--window-size=1140,660",
            ]);
            #[cfg(target_os = "linux")]
            {
                cmd.args([
                    "--ozone-platform-hint=auto",
                    "--enable-features=WaylandFractionalScaleV1",
                ]);
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            if spawn_quiet(&mut cmd) {
                return true;
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        if spawn_quiet(std::process::Command::new("firefox").arg("--new-window").arg(url)) {
            return true;
        }
    }
    open::that(url).is_ok()
}

/// Starts a browser with nothing to read or say, and waits for it on a thread of its own; false when it did not start.
#[cfg(any(target_os = "linux", target_os = "windows"))]
fn spawn_quiet(cmd: &mut std::process::Command) -> bool {
    let Ok(mut child) = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return false;
    };
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_profile_tag_names_the_browser() {
        assert_eq!(
            browser_profile_tag(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
            "msedge"
        );
        assert_eq!(browser_profile_tag("/usr/bin/brave-origin"), "brave-origin");
        assert_eq!(browser_profile_tag(""), "chromium");
    }
}
