//! Starting a browser with everything it opens, and closing all of it, even when Rooftop crashes.

use std::{
    path::Path,
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;

pub(super) mod linux_proc {
    use std::os::fd::{FromRawFd, OwnedFd};

    pub const SIGTERM: i32 = 15;
    pub const SIGKILL: i32 = 9;
    // Linux O_CLOEXEC on x86_64, aarch64, x86, arm, riscv64, loongarch64.
    const O_CLOEXEC: i32 = 0o2000000;

    unsafe extern "C" {
        pub fn setpgid(pid: i32, pgid: i32) -> i32;
        pub fn kill(pid: i32, sig: i32) -> i32;
        fn pipe2(fds: *mut i32, flags: i32) -> i32;
    }

    pub fn create_cloexec_pipe() -> std::io::Result<(OwnedFd, OwnedFd)> {
        let mut fds = [-1i32; 2];
        let rc = unsafe { pipe2(fds.as_mut_ptr(), O_CLOEXEC) };
        if rc != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: `pipe2` succeeded and returned two freshly opened unique FDs.
        let read_fd = unsafe { OwnedFd::from_raw_fd(fds[0]) };
        let write_fd = unsafe { OwnedFd::from_raw_fd(fds[1]) };
        Ok((read_fd, write_fd))
    }

    pub fn signal_group(pgid: i32, sig: i32) -> bool {
        if pgid <= 1 {
            return false;
        }
        unsafe { kill(-pgid, sig) == 0 }
    }

    pub fn signal_pid(pid: i32, sig: i32) -> bool {
        if pid <= 1 {
            return false;
        }
        unsafe { kill(pid, sig) == 0 }
    }

    pub fn group_alive(pgid: i32) -> bool {
        signal_group(pgid, 0)
    }

    pub fn pid_alive(pid: u32) -> bool {
        if pid <= 1 {
            return false;
        }
        if !signal_pid(pid as i32, 0) {
            return false;
        }
        // A zombie process (`Z`) still answers `kill(pid, 0) == 0`; treat it as dead.
        if let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            if super::parse_proc_stat_state_ppid_pgrp(&stat).is_some_and(|(st, _, _)| st == 'Z') {
                return false;
            }
        }
        true
    }
}

/// POSIX shell supervisor run as the process-group leader (`setpgid(0, 0)`) on Linux.
/// Keeps the entire browser tree inside one process group and kills `-$$` immediately on
/// parent crash, SIGKILL, update relaunch, or Watch stop via an `O_CLOEXEC` pipe EOF watcher.
const LINUX_WATCH_SUPERVISOR_SH: &str = concat!(
    "exec 3<&0; exec 0</dev/null; ",
    "(exec >/dev/null 2>&1; trap '' TERM; IFS= read -r _ <&3; exec 3<&-; ",
    "kill -TERM -$$ 2>/dev/null; sleep 0.3 2>/dev/null || sleep 1; ",
    "kill -KILL -$$ 2>/dev/null) & ",
    "watcher=$!; exec 3<&-; ",
    "\"$@\" & child=$!; ",
    "trap 'kill -TERM \"$child\" 2>/dev/null || true' TERM INT HUP; ",
    "while true; do wait \"$child\"; rc=$?; ",
    "if [ \"$rc\" -le 128 ] || ! kill -0 \"$child\" 2>/dev/null; then break; fi; done; ",
    "kill -KILL \"$watcher\" 2>/dev/null || true; exit \"$rc\""
);

/// POSIX shell supervisor that starts a private hidden `Xvfb` display and runs a real
/// non-CDP, non-headless Chromium/Brave window inside it under ONE process group (`setpgid(0, 0)`).
/// Parent quit, Watch stop, or SIGKILL (`O_CLOEXEC` pipe EOF) kills both browser and `Xvfb`.
const LINUX_XVFB_SUPERVISOR_SH: &str = concat!(
    "exec 3<&0; exec 0</dev/null; ",
    "xvfb=\"$1\"; disp=\"$2\"; w=\"$3\"; h=\"$4\"; shift 4; ",
    "(exec >/dev/null 2>&1; trap '' TERM; IFS= read -r _ <&3; exec 3<&-; ",
    "kill -TERM -$$ 2>/dev/null; sleep 0.6 2>/dev/null || sleep 1; ",
    "kill -KILL -$$ 2>/dev/null; ",
    "rm -f \"/tmp/.X11-unix/X$disp\" \"/tmp/.X$disp-lock\" 2>/dev/null) & ",
    "watcher=$!; exec 3<&-; ",
    "\"$xvfb\" \":$disp\" -screen 0 \"${w}x${h}x24\" -ac -nolisten tcp -nocursor >/dev/null 2>&1 & ",
    "xpid=$!; ",
    "i=0; ",
    "while [ ! -S \"/tmp/.X11-unix/X$disp\" ] && [ \"$i\" -lt 80 ]; do ",
    "  kill -0 \"$xpid\" 2>/dev/null || { kill -KILL \"$watcher\" 2>/dev/null || true; exit 1; }; ",
    "  sleep 0.05 2>/dev/null || sleep 1; ",
    "  i=$((i + 1)); ",
    "done; ",
    "if [ ! -S \"/tmp/.X11-unix/X$disp\" ]; then ",
    "  kill -TERM \"$xpid\" 2>/dev/null || true; ",
    "  kill -KILL \"$watcher\" 2>/dev/null || true; ",
    "  exit 1; ",
    "fi; ",
    "export DISPLAY=\":$disp\"; unset WAYLAND_DISPLAY; export XDG_SESSION_TYPE=x11; ",
    "\"$@\" & child=$!; ",
    "trap 'kill -TERM \"$child\" \"$xpid\" 2>/dev/null || true' TERM INT HUP; ",
    "while true; do wait \"$child\"; rc=$?; ",
    "if [ \"$rc\" -le 128 ] || ! kill -0 \"$child\" 2>/dev/null; then break; fi; done; ",
    "kill -TERM \"$xpid\" 2>/dev/null || true; ",
    "wait \"$xpid\" 2>/dev/null || true; ",
    "rm -f \"/tmp/.X11-unix/X$disp\" \"/tmp/.X$disp-lock\" 2>/dev/null || true; ",
    "kill -KILL \"$watcher\" 2>/dev/null || true; exit \"$rc\""
);

static NEXT_GUARD_ID: AtomicU64 = AtomicU64::new(1);

static ACTIVE_WATCH_GUARDS: Mutex<Vec<(u64, Arc<ChildKillHandle>)>> = Mutex::new(Vec::new());

struct LinuxKillState {
    pgid: i32,
    lifecycle_write: Option<std::os::fd::OwnedFd>,
    done: bool,
}

pub(super) struct ChildKillHandle {
    id: u64,
    state: Mutex<LinuxKillState>,
}

impl ChildKillHandle {
    fn register_linux(pgid: i32, lifecycle_write: Option<std::os::fd::OwnedFd>) -> Arc<Self> {
        let id = NEXT_GUARD_ID.fetch_add(1, Ordering::Relaxed);
        let handle = Arc::new(Self {
            id,
            state: Mutex::new(LinuxKillState {
                pgid,
                lifecycle_write,
                done: false,
            }),
        });
        ACTIVE_WATCH_GUARDS.lock().push((id, handle.clone()));
        handle
    }

    fn unregister(&self) {
        ACTIVE_WATCH_GUARDS.lock().retain(|(id, _)| *id != self.id);
    }

    #[cfg(test)]
    pub(super) fn close_lifecycle_pipe_only_for_test(&self) {
        let _ = self.state.lock().lifecycle_write.take();
    }

    pub(super) fn mark_reaped_and_unregister(&self) {
        {
            let mut st = self.state.lock();
            st.done = true;
            st.lifecycle_write = None;
        }
        self.unregister();
    }

    pub(super) fn terminate_sync(&self, grace: Duration) {
        let pgid = {
            let mut st = self.state.lock();
            if st.done {
                return;
            }
            let _ = st.lifecycle_write.take();
            linux_proc::signal_group(st.pgid, linux_proc::SIGTERM);
            st.pgid
        };
        if !grace.is_zero() && pgid > 1 {
            let deadline = Instant::now() + grace;
            while Instant::now() < deadline
                && linux_proc::pid_alive(pgid as u32)
                && linux_proc::group_alive(pgid)
            {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        let mut st = self.state.lock();
        if !st.done {
            linux_proc::signal_group(st.pgid, linux_proc::SIGKILL);
            st.done = true;
        }
        drop(st);
        self.unregister();
    }

    pub(super) fn terminate_immediate_on_drop(&self) {
        let mut st = self.state.lock();
        if !st.done {
            let _ = st.lifecycle_write.take();
            linux_proc::signal_group(st.pgid, linux_proc::SIGKILL);
            st.done = true;
        }
        drop(st);
        self.unregister();
    }

    pub(super) async fn terminate_async(&self, child: &mut tokio::process::Child) {
        let pgid_opt = {
            let mut st = self.state.lock();
            if st.done {
                None
            } else {
                let _ = st.lifecycle_write.take();
                linux_proc::signal_group(st.pgid, linux_proc::SIGTERM);
                Some(st.pgid)
            }
        };
        let Some(pgid) = pgid_opt else {
            let _ = tokio::time::timeout(Duration::from_millis(200), child.wait()).await;
            self.unregister();
            return;
        };
        if tokio::time::timeout(Duration::from_millis(250), child.wait())
            .await
            .is_err()
        {
            {
                let mut st = self.state.lock();
                if !st.done {
                    linux_proc::signal_group(pgid, linux_proc::SIGKILL);
                    st.done = true;
                }
            }
            let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
        }
        self.mark_reaped_and_unregister();
    }
}

pub fn shutdown_all_watch_browsers_sync() {
    let handles: Vec<Arc<ChildKillHandle>> = ACTIVE_WATCH_GUARDS
        .lock()
        .drain(..)
        .map(|(_, h)| h)
        .collect();
    if handles.is_empty() {
        return;
    }
    let mut live_pgids = Vec::with_capacity(handles.len());
    for h in &handles {
        let mut st = h.state.lock();
        if !st.done {
            let _ = st.lifecycle_write.take();
            linux_proc::signal_group(st.pgid, linux_proc::SIGTERM);
            if st.pgid > 1 {
                live_pgids.push(st.pgid);
            }
        }
    }
    if !live_pgids.is_empty() {
        let deadline = Instant::now() + Duration::from_millis(220);
        while Instant::now() < deadline
            && live_pgids
                .iter()
                .any(|&pg| linux_proc::pid_alive(pg as u32) && linux_proc::group_alive(pg))
        {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    for h in &handles {
        let mut st = h.state.lock();
        if !st.done {
            linux_proc::signal_group(st.pgid, linux_proc::SIGKILL);
            st.done = true;
        }
    }
}

pub fn shutdown_all_watch_browsers_from_panic() {
    let Some(mut guard) = ACTIVE_WATCH_GUARDS.try_lock() else {
        return;
    };
    let handles: Vec<Arc<ChildKillHandle>> = guard.drain(..).map(|(_, h)| h).collect();
    drop(guard);
    for h in &handles {
        if let Some(mut st) = h.state.try_lock() {
            if !st.done {
                let _ = st.lifecycle_write.take();
                linux_proc::signal_group(st.pgid, linux_proc::SIGKILL);
                st.done = true;
            }
        }
    }
}

/// Parses `(state, ppid, pgrp)` from `/proc/<pid>/stat` safely even when `comm` contains spaces or `)`.
pub(super) fn parse_proc_stat_state_ppid_pgrp(stat: &str) -> Option<(char, u32, i32)> {
    let close = stat.rfind(')')?;
    let rest = stat.get(close + 1..)?.trim_start();
    let mut fields = rest.split_whitespace();
    let state = fields.next()?.chars().next()?;
    let ppid = fields.next()?.parse::<u32>().ok()?;
    let pgrp = fields.next()?.parse::<i32>().ok()?;
    Some((state, ppid, pgrp))
}

pub(super) fn parse_proc_stat_ppid_pgrp(stat: &str) -> Option<(u32, i32)> {
    parse_proc_stat_state_ppid_pgrp(stat).map(|(_, ppid, pgrp)| (ppid, pgrp))
}

pub(super) fn spawn_supervised_xvfb_browser(
    xvfb_bin: &str,
    display: u32,
    width: u32,
    height: u32,
    browser_bin: &str,
    browser_args: &[&str],
) -> Result<(tokio::process::Child, Arc<ChildKillHandle>), String> {
    if !Path::new("/bin/sh").is_file() {
        return Err("/bin/sh not available".to_string());
    }
    let pipe_pair = linux_proc::create_cloexec_pipe().ok();
    let disp_s = display.to_string();
    let w_s = width.to_string();
    let h_s = height.to_string();
    let mut cmd = tokio::process::Command::new("/bin/sh");
    cmd.args([
        "-c",
        LINUX_XVFB_SUPERVISOR_SH,
        "_",
        xvfb_bin,
        &disp_s,
        &w_s,
        &h_s,
        browser_bin,
    ])
    .args(browser_args);
    let lifecycle_write = if let Some((read_fd, write_fd)) = pipe_pair {
        cmd.stdin(Stdio::from(read_fd));
        Some(write_fd)
    } else {
        cmd.stdin(Stdio::null());
        None
    };
    spawn_in_own_group(cmd, lifecycle_write, &format!("xvfb watch spawn failed ({browser_bin})"))
}

pub(super) fn spawn_supervised_linux_command(
    bin: &str,
    args: &[&str],
) -> Result<(tokio::process::Child, Arc<ChildKillHandle>), String> {
    let use_supervisor = Path::new("/bin/sh").is_file();
    let pipe_pair = if use_supervisor {
        linux_proc::create_cloexec_pipe().ok()
    } else {
        None
    };
    let (cmd, lifecycle_write) = if let Some((read_fd, write_fd)) = pipe_pair {
        let mut c = tokio::process::Command::new("/bin/sh");
        c.args(["-c", LINUX_WATCH_SUPERVISOR_SH, "_", bin])
            .args(args)
            .stdin(Stdio::from(read_fd));
        (c, Some(write_fd))
    } else {
        let mut c = tokio::process::Command::new(bin);
        c.args(args).stdin(Stdio::null());
        (c, None)
    };
    spawn_in_own_group(cmd, lifecycle_write, &format!("spawn failed ({bin})"))
}

/// Starts `cmd` at the head of its own process group, so stopping the group stops all it started; `what` heads the error.
fn spawn_in_own_group(
    mut cmd: tokio::process::Command,
    lifecycle_write: Option<std::os::fd::OwnedFd>,
    what: &str,
) -> Result<(tokio::process::Child, Arc<ChildKillHandle>), String> {
    // SAFETY: `setpgid(0, 0)` is strictly async-signal-safe per POSIX.1-2008.
    unsafe {
        cmd.pre_exec(|| {
            if linux_proc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    cmd.stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = cmd
        .spawn()
        .map_err(|e| format!("{what}: {e}"))?;
    let pgid = child.id().unwrap_or(0) as i32;
    let kill_handle = ChildKillHandle::register_linux(pgid, lifecycle_write);
    Ok((child, kill_handle))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::watch::{linux::LINUX_SUPERVISOR_TEST_LOCK, shutdown_all_cdp_browsers_sync};

    #[test]
    fn proc_stat_parser_handles_spaces_and_parens_in_comm() {
        assert_eq!(
            parse_proc_stat_state_ppid_pgrp("3182594 (brave) S 1 3182594 4102 0 -1 4194304"),
            Some(('S', 1, 3182594))
        );
        assert_eq!(
            parse_proc_stat_state_ppid_pgrp("999 (Web (Isolated) Content) Z 42 777 42 0 -1"),
            Some(('Z', 42, 777))
        );
        assert_eq!(parse_proc_stat_ppid_pgrp("malformed"), None);
    }

    #[test]
    fn linux_supervisor_kills_forked_grandchild_on_pipe_eof_and_shutdown_sync() {
        let _guard = LINUX_SUPERVISOR_TEST_LOCK.lock();
        use tokio::io::AsyncBufReadExt;

        let rt = tokio::runtime::Runtime::new().unwrap();
        let _rt_guard = rt.enter();
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let wrapper_path = std::env::temp_dir().join(format!(
            "rooftop-mock-wrapper-{}-{nonce}.sh",
            std::process::id()
        ));
        std::fs::write(
            &wrapper_path,
            "#!/bin/sh\nsleep 60 &\nchild=$!\necho \"GRANDCHILD=$child\" >&2\nwait \"$child\" || true\n",
        )
        .unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&wrapper_path, std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
        let wrapper_str = wrapper_path.to_string_lossy().into_owned();

        let wait_dead = |pid: u32, max_ms: u64| -> bool {
            let deadline = std::time::Instant::now() + std::time::Duration::from_millis(max_ms);
            while std::time::Instant::now() < deadline {
                if !std::path::Path::new(&format!("/proc/{pid}")).exists() {
                    return true;
                }
                if let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) {
                    if parse_proc_stat_state_ppid_pgrp(&stat).is_some_and(|(st, _, _)| st == 'Z') {
                        return true;
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            false
        };

        // Case 1: global synchronous shutdown (`shutdown_all_cdp_browsers_sync`) kills both
        // the wrapper and its forked grandchild cleanly.
        let (mut child1, _kh1, gc1) = rt.block_on(async {
            let (mut c, kh) = spawn_supervised_linux_command(&wrapper_str, &[])
                .expect("spawn supervised mock wrapper");
            let stderr = c.stderr.take().unwrap();
            let mut lines = tokio::io::BufReader::new(stderr).lines();
            let line = tokio::time::timeout(std::time::Duration::from_secs(3), lines.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let gc: u32 = line
                .strip_prefix("GRANDCHILD=")
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            (c, kh, gc)
        });
        assert!(std::path::Path::new(&format!("/proc/{gc1}")).exists());
        shutdown_all_cdp_browsers_sync();
        let _ = rt.block_on(tokio::time::timeout(
            std::time::Duration::from_secs(2),
            child1.wait(),
        ));
        assert!(
            wait_dead(gc1, 1500),
            "forked grandchild {gc1} survived shutdown_all_cdp_browsers_sync()"
        );

        // Case 2: dropping only the lifecycle pipe write end (simulating Rooftop dying via SIGKILL)
        // causes the in-child supervisor to kill the entire process group including the grandchild.
        let (mut child2, kh2, gc2) = rt.block_on(async {
            let (mut c, kh) = spawn_supervised_linux_command(&wrapper_str, &[])
                .expect("spawn supervised mock wrapper 2");
            let stderr = c.stderr.take().unwrap();
            let mut lines = tokio::io::BufReader::new(stderr).lines();
            let line = tokio::time::timeout(std::time::Duration::from_secs(3), lines.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let gc: u32 = line
                .strip_prefix("GRANDCHILD=")
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            (c, kh, gc)
        });
        assert!(std::path::Path::new(&format!("/proc/{gc2}")).exists());
        kh2.close_lifecycle_pipe_only_for_test();
        let _ = rt.block_on(tokio::time::timeout(
            std::time::Duration::from_secs(2),
            child2.wait(),
        ));
        assert!(
            wait_dead(gc2, 2000),
            "forked grandchild {gc2} survived lifecycle pipe EOF (SIGKILL simulation)"
        );
        kh2.terminate_sync(std::time::Duration::ZERO);

        let _ = std::fs::remove_file(&wrapper_path);
    }
}
