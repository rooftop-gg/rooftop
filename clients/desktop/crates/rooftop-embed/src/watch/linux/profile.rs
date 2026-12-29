//! The folder each hidden browser keeps its settings in, and the clean-up of those a crash left behind.

use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use super::process::{linux_proc, parse_proc_stat_ppid_pgrp};
use crate::watch::external_window::browser_profile_tag;

/// Seeds Chromium/Brave profile state so isolated Watch profiles open directly into the player
/// with zero first-run onboarding modal (including Brave Origin) and zero Translate popup.
pub(super) fn seed_browser_profile_dir(profile_dir: &Path, bin: &str) {
    let first_run = profile_dir.join("First Run");
    if !first_run.exists() {
        let _ = std::fs::write(&first_run, b"");
    }
    let default_dir = profile_dir.join("Default");
    let _ = std::fs::create_dir_all(&default_dir);
    let prefs_path = default_dir.join("Preferences");
    if !prefs_path.exists() {
        let _ = std::fs::write(
            &prefs_path,
            r#"{"translate":{"enabled":false},"browser":{"check_default_browser":false}}"#,
        );
    }
    let tag = browser_profile_tag(bin);
    if tag.contains("brave") {
        let ls_path = profile_dir.join("Local State");
        let mut root = std::fs::read_to_string(&ls_path)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({}));
        let already_ok = root
            .get("brave")
            .and_then(|b| b.get("origin"))
            .and_then(|o| o.get("free_tier_accepted"))
            .and_then(|v| v.as_bool())
            == Some(true);
        if !already_ok {
            if let Some(obj) = root.as_object_mut() {
                let brave = obj.entry("brave").or_insert_with(|| serde_json::json!({}));
                if let Some(bobj) = brave.as_object_mut() {
                    bobj.insert(
                        "origin".to_string(),
                        serde_json::json!({
                            "free_tier_accepted": true,
                            "policies_were_enforced": true,
                            "purchase_validated": true
                        }),
                    );
                }
            }
            if let Ok(serialized) = serde_json::to_string(&root) {
                let _ = std::fs::write(&ls_path, serialized);
            }
        }
    }
}

const OWNER_PID_FILE: &str = "rooftop-owner.pid";

/// Verifies that a `/proc/<pid>/cmdline` NUL-delimited byte slice belongs to Rooftop's
/// legacy headless Watch Together browser (`--headless=new`) OR supervised Watch app window
/// (`--app=http://127.0.0.1:`) using the exact given `profile_dir`.
pub(super) fn cmdline_matches_watch_profile(
    cmdline: &[u8],
    profile_dir: &Path,
    allow_app_mode: bool,
) -> bool {
    let mut has_marker = false;
    let mut has_profile = false;
    let expected_raw = profile_dir.to_string_lossy();
    let expected_canon = std::fs::canonicalize(profile_dir).ok();
    for arg_bytes in cmdline.split(|&b| b == 0) {
        let Ok(arg) = std::str::from_utf8(arg_bytes) else {
            continue;
        };
        if arg == "--headless=new"
            || (allow_app_mode
                && (arg.starts_with("--app=http://localhost:")
                    || arg.starts_with("--app=http://127.0.0.1:")))
        {
            has_marker = true;
        } else if let Some(val) = arg.strip_prefix("--user-data-dir=") {
            if val == expected_raw.as_ref() {
                has_profile = true;
            } else if let (Some(ec), Ok(vc)) = (expected_canon.as_ref(), std::fs::canonicalize(val))
            {
                if vc == *ec {
                    has_profile = true;
                }
            }
        }
    }
    has_marker && has_profile
}

#[cfg(test)]
pub(super) fn cmdline_matches_watch_cdp_profile(cmdline: &[u8], profile_dir: &Path) -> bool {
    cmdline_matches_watch_profile(cmdline, profile_dir, false)
}

fn parse_singleton_lock_pid(dir: &Path) -> Option<u32> {
    let lock = dir.join("SingletonLock");
    let target = std::fs::read_link(&lock).ok()?;
    let target_str = target.to_string_lossy();
    let pid_str = target_str.rsplit('-').next()?;
    let pid = pid_str.parse::<u32>().ok()?;
    (pid > 1).then_some(pid)
}

pub(super) fn cmdline_looks_like_rooftop_owner(cmdline: &[u8]) -> bool {
    let mut args = cmdline.split(|&b| b == 0).filter(|a| !a.is_empty());
    let Some(argv0) = args.next() else {
        return false;
    };
    if args.any(|a| a.starts_with(b"--user-data-dir=")) {
        return false;
    }
    let a0 = String::from_utf8_lossy(argv0).to_ascii_lowercase();
    a0.contains("rooftop") || a0.contains(".mount_roofto")
}

fn pid_looks_like_rooftop(pid: u32) -> bool {
    let Ok(bytes) = std::fs::read(format!("/proc/{pid}/cmdline")) else {
        return false;
    };
    if cmdline_looks_like_rooftop_owner(&bytes) {
        return true;
    }
    if bytes
        .split(|&b| b == 0)
        .any(|a| a.starts_with(b"--user-data-dir="))
    {
        return false;
    }
    if let Ok(exe) = std::fs::read_link(format!("/proc/{pid}/exe")) {
        let exe_low = exe.to_string_lossy().to_ascii_lowercase();
        if exe_low.contains("rooftop") || exe_low.contains(".mount_roofto") {
            return true;
        }
    }
    false
}

fn has_live_rooftop_ancestor(pid: u32) -> bool {
    let mut cur = pid;
    for _ in 0..8 {
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{cur}/stat")) else {
            break;
        };
        let Some((ppid, _)) = parse_proc_stat_ppid_pgrp(&stat) else {
            break;
        };
        if ppid <= 1 {
            return false;
        }
        if pid_looks_like_rooftop(ppid) {
            return true;
        }
        if let Ok(comm) = std::fs::read_to_string(format!("/proc/{ppid}/comm")) {
            if comm.trim() == "systemd" {
                return false;
            }
        }
        cur = ppid;
    }
    false
}

pub(super) fn reap_orphan_in_profile_dir(dir: &Path) {
    let Some(pid) = parse_singleton_lock_pid(dir) else {
        return;
    };
    if !linux_proc::pid_alive(pid) {
        return;
    }
    let Ok(cmdline) = std::fs::read(format!("/proc/{pid}/cmdline")) else {
        return;
    };
    let is_app_dir = dir
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("watch-app-") || n.starts_with("watch-inline-"));
    if !cmdline_matches_watch_profile(&cmdline, dir, is_app_dir) {
        return;
    }
    let owner_path = dir.join(OWNER_PID_FILE);
    if let Ok(raw) = std::fs::read_to_string(&owner_path) {
        if let Ok(owner_pid) = raw.trim().parse::<u32>() {
            if owner_pid == std::process::id() {
                return;
            }
            if linux_proc::pid_alive(owner_pid) && pid_looks_like_rooftop(owner_pid) {
                return;
            }
        }
    } else if has_live_rooftop_ancestor(pid) {
        return;
    }

    let pgrp = std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|s| parse_proc_stat_ppid_pgrp(&s))
        .map(|(_, pg)| pg);

    rooftop_core::diag::log(format!(
        "reaping orphaned watch browser pid={pid} dir={}",
        dir.display()
    ));

    let kill_whole_group = pgrp == Some(pid as i32);
    if kill_whole_group {
        linux_proc::signal_group(pid as i32, linux_proc::SIGTERM);
    } else {
        linux_proc::signal_pid(pid as i32, linux_proc::SIGTERM);
    }
    let deadline = Instant::now() + Duration::from_millis(350);
    while Instant::now() < deadline && linux_proc::pid_alive(pid) {
        std::thread::sleep(Duration::from_millis(25));
    }
    if linux_proc::pid_alive(pid) {
        if kill_whole_group {
            linux_proc::signal_group(pid as i32, linux_proc::SIGKILL);
        } else {
            linux_proc::signal_pid(pid as i32, linux_proc::SIGKILL);
        }
        let kill_deadline = Instant::now() + Duration::from_millis(150);
        while Instant::now() < kill_deadline && linux_proc::pid_alive(pid) {
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    let _ = std::fs::remove_file(&owner_path);
}

pub fn reap_orphaned_watch_browsers() {
    let base = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("rooftop");
    let Ok(entries) = std::fs::read_dir(&base) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with("watch-cdp-")
            || name.starts_with("watch-app-")
            || name.starts_with("watch-inline-")
        {
            reap_orphan_in_profile_dir(&path);
        }
    }
}

fn is_profile_in_use(dir: &Path) -> bool {
    let Some(pid) = parse_singleton_lock_pid(dir) else {
        return false;
    };
    Path::new(&format!("/proc/{pid}")).exists()
}

pub(super) struct ProfileDirGuard {
    pub(super) path: PathBuf,
    is_temp: bool,
}

impl Drop for ProfileDirGuard {
    fn drop(&mut self) {
        if self.is_temp {
            let _ = std::fs::remove_dir_all(&self.path);
        } else {
            let owner = self.path.join(OWNER_PID_FILE);
            if std::fs::read_to_string(&owner)
                .ok()
                .and_then(|s| s.trim().parse::<u32>().ok())
                == Some(std::process::id())
            {
                let _ = std::fs::remove_file(owner);
            }
        }
    }
}

pub(super) fn prepare_watch_profile_dir(bin: &str, prefix: &str) -> ProfileDirGuard {
    let tag = browser_profile_tag(bin);
    let persistent = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("rooftop")
        .join(format!("{prefix}{tag}"));
    if persistent.is_dir() {
        reap_orphan_in_profile_dir(&persistent);
    }
    if std::fs::create_dir_all(&persistent).is_ok() && !is_profile_in_use(&persistent) {
        for name in [
            "SingletonLock",
            "SingletonSocket",
            "SingletonCookie",
            "DevToolsActivePort",
        ] {
            let _ = std::fs::remove_file(persistent.join(name));
        }
        seed_browser_profile_dir(&persistent, bin);
        let _ = std::fs::write(
            persistent.join(OWNER_PID_FILE),
            std::process::id().to_string(),
        );
        return ProfileDirGuard {
            path: persistent,
            is_temp: false,
        };
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp = std::env::temp_dir().join(format!(
        "rooftop-{prefix}{tag}-{}-{nonce}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&temp);
    seed_browser_profile_dir(&temp, bin);
    let _ = std::fs::write(temp.join(OWNER_PID_FILE), std::process::id().to_string());
    ProfileDirGuard {
        path: temp,
        is_temp: true,
    }
}

pub(super) fn prepare_watch_app_profile_dir(bin: &str) -> ProfileDirGuard {
    prepare_watch_profile_dir(bin, "watch-app-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cmdline_matcher_strictly_requires_headless_or_loopback_app_and_exact_profile() {
        let cdp_profile = std::path::Path::new("/home/user/.cache/rooftop/watch-cdp-brave-origin");
        let valid_cdp = b"/opt/brave-origin-bin/brave\0--headless=new\0--user-data-dir=/home/user/.cache/rooftop/watch-cdp-brave-origin\0about:blank\0";
        assert!(cmdline_matches_watch_cdp_profile(valid_cdp, cdp_profile));

        // Interactive user browser (no --headless=new and no loopback --app) must NEVER match.
        let normal_browser = b"/opt/brave-origin-bin/brave\0--user-data-dir=/home/user/.cache/rooftop/watch-cdp-brave-origin\0";
        assert!(!cmdline_matches_watch_cdp_profile(
            normal_browser,
            cdp_profile
        ));

        // Watch app profile strictly requires loopback --app=http://localhost: (or legacy 127.0.0.1) AND exact profile.
        let app_profile = std::path::Path::new("/home/user/.cache/rooftop/watch-app-brave-origin");
        let valid_app = b"/opt/brave-origin-bin/brave\0--app=http://localhost:43210/watch?t=abc\0--user-data-dir=/home/user/.cache/rooftop/watch-app-brave-origin\0";
        assert!(cmdline_matches_watch_profile(valid_app, app_profile, true));
        let legacy_app = b"/opt/brave-origin-bin/brave\0--app=http://127.0.0.1:43210/watch?t=abc\0--user-data-dir=/home/user/.cache/rooftop/watch-app-brave-origin\0";
        assert!(cmdline_matches_watch_profile(legacy_app, app_profile, true));
        let external_app = b"/opt/brave-origin-bin/brave\0--app=https://example.com/\0--user-data-dir=/home/user/.cache/rooftop/watch-app-brave-origin\0";
        assert!(!cmdline_matches_watch_profile(
            external_app,
            app_profile,
            true
        ));

        let other_profile = b"/opt/brave-origin-bin/brave\0--headless=new\0--user-data-dir=/home/user/.config/BraveSoftware/Default\0";
        assert!(!cmdline_matches_watch_cdp_profile(
            other_profile,
            cdp_profile
        ));

        let wrapper = b"/bin/bash\0/opt/brave-origin-bin/brave-origin\0--headless=new\0--user-data-dir=/home/user/.cache/rooftop/watch-cdp-profile\0";
        assert!(!cmdline_looks_like_rooftop_owner(wrapper));
        assert!(cmdline_looks_like_rooftop_owner(
            b"/home/user/.local/bin/Rooftop.AppImage\0"
        ));
        assert!(cmdline_looks_like_rooftop_owner(
            b"/tmp/.mount_RooftoXYZ/usr/bin/rooftop-native\0"
        ));
    }

    #[test]
    fn orphan_reaper_kills_dead_owner_and_spares_live_owner_and_normal_browser() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("rooftop-reap-test-{}-{nonce}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir_arg = format!("--user-data-dir={}", dir.display());

        // `; :` keeps the shell: with a single command it becomes `sleep`, and loses the name it is known by.
        let mut dummy = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 60; :", "_", "--headless=new", &dir_arg])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = dummy.id();
        std::os::unix::fs::symlink(format!("localhost-{pid}"), dir.join("SingletonLock")).unwrap();

        // 1. Live owner (our own PID): MUST NOT be killed.
        std::fs::write(
            dir.join("rooftop-owner.pid"),
            std::process::id().to_string(),
        )
        .unwrap();
        reap_orphan_in_profile_dir(&dir);
        assert!(
            dummy.try_wait().unwrap().is_none(),
            "reaper must not touch a browser owned by a live Rooftop PID"
        );

        // 2. Dead owner PID: MUST be reaped.
        std::fs::write(dir.join("rooftop-owner.pid"), "99999999").unwrap();
        reap_orphan_in_profile_dir(&dir);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < deadline && dummy.try_wait().unwrap().is_none() {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert!(
            dummy.try_wait().unwrap().is_some(),
            "reaper must kill an orphaned browser whose owner PID is dead"
        );

        // 3. Normal interactive browser (missing marker): MUST NEVER be killed even with dead owner.
        let _ = std::fs::remove_file(dir.join("SingletonLock"));
        let mut normal = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 60; :", "_", &dir_arg])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let npid = normal.id();
        std::os::unix::fs::symlink(format!("localhost-{npid}"), dir.join("SingletonLock")).unwrap();
        std::fs::write(dir.join("rooftop-owner.pid"), "99999999").unwrap();
        reap_orphan_in_profile_dir(&dir);
        assert!(
            normal.try_wait().unwrap().is_none(),
            "reaper must never kill a process without --headless=new or loopback --app"
        );
        let _ = normal.kill();
        let _ = normal.wait();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn seed_browser_profile_dir_seeds_brave_origin_and_disables_translate() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("rooftop-seed-test-{}-{nonce}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Existing unrelated Local State key must be preserved.
        std::fs::write(dir.join("Local State"), r#"{"custom_key":42}"#).unwrap();

        seed_browser_profile_dir(&dir, "/usr/bin/brave-origin");

        assert!(dir.join("First Run").exists());
        let prefs = std::fs::read_to_string(dir.join("Default").join("Preferences")).unwrap();
        assert!(prefs.contains("\"translate\":{\"enabled\":false}"));
        let ls: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("Local State")).unwrap())
                .unwrap();
        assert_eq!(ls["custom_key"], 42);
        assert_eq!(ls["brave"]["origin"]["free_tier_accepted"], true);
        assert_eq!(ls["brave"]["origin"]["purchase_validated"], true);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
