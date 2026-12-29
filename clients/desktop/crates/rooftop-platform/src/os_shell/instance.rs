//! One Rooftop at a time: a second launch hands its link to the first and stops.

use std::path::PathBuf;
use tokio::sync::mpsc;

use super::OsCommand;

/// Single-instance IPC guard.
/// On Unix, holds an exclusive OS kernel `flock` (`File::try_lock`) on `<config>/rooftop-native/instance.lock`
/// plus a local domain socket so launching a second instance (or clicking a `rooftop://` URL) NEVER races,
/// NEVER unlinks the live instance's socket, forwards the deep link/focus request, and exits immediately.
pub struct SingleInstanceGuard {
    #[cfg(unix)]
    sock_path: PathBuf,
    #[cfg(unix)]
    _lock_file: Option<std::fs::File>,
    #[cfg(target_os = "windows")]
    mutex_handle: isize,
    #[cfg(target_os = "windows")]
    _lock_file: Option<std::fs::File>,
}

#[cfg(unix)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if !self.sock_path.as_os_str().is_empty() {
            let _ = std::fs::remove_file(&self.sock_path);
        }
        // Explicitly release the BSD flock before closing the fd so a concurrently
        // spawning child process holding a transient OFD reference never keeps it locked.
        if let Some(ref file) = self._lock_file {
            let _ = file.unlock();
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(windows_ipc_port_path());
        if self.mutex_handle != 0 {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.mutex_handle as _);
            }
        }
    }
}

fn instance_lock_path() -> PathBuf {
    if let Some(cfg) = dirs::config_dir() {
        let dir = cfg.join("rooftop-native");
        let _ = std::fs::create_dir_all(&dir);
        return dir.join("instance.lock");
    }
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "user".into());
    std::env::temp_dir().join(format!("rooftop-native-{user}.lock"))
}

#[cfg(unix)]
fn instance_socket_path() -> PathBuf {
    if let Some(dir) = std::env::var("XDG_RUNTIME_DIR").ok().filter(|s| !s.is_empty()) {
        return PathBuf::from(dir).join("rooftop-native.sock");
    }
    if let Some(cache) = dirs::cache_dir() {
        let dir = cache.join("rooftop-native");
        let sock = dir.join("ipc.sock");
        // Unix domain socket sun_path limit is 104 bytes on macOS / 108 on Linux
        if sock.to_string_lossy().len() <= 96 {
            let _ = std::fs::create_dir_all(&dir);
            return sock;
        }
    }
    let user = std::env::var("USER").unwrap_or_else(|_| "user".into());
    PathBuf::from(format!("/tmp/rooftop-native-{user}.sock"))
}

#[cfg(unix)]
fn try_acquire_instance_lock(lock_path: &std::path::Path) -> std::io::Result<Option<std::fs::File>> {
    use std::fs::{OpenOptions, TryLockError};
    if let Some(parent) = lock_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
}

#[cfg(unix)]
fn notify_running_unix_instance(lock_path: &std::path::Path, default_sock: &std::path::Path, msg: &str) {
    use std::io::Write;
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    // Retry briefly in case Instance 1 just acquired the kernel lock and is binding its IPC socket.
    for _ in 0..30 {
        let mut candidates = Vec::with_capacity(2);
        if let Ok(raw) = std::fs::read_to_string(lock_path) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                candidates.push(PathBuf::from(trimmed));
            }
        }
        if !candidates.iter().any(|p| p == default_sock) {
            candidates.push(default_sock.to_path_buf());
        }
        for sock in &candidates {
            if let Ok(mut stream) = UnixStream::connect(sock) {
                let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                let _ = stream.write_all(msg.as_bytes());
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// What a second launch tells the first: the link it was opened with, or only to come forward.
#[cfg(any(unix, target_os = "windows"))]
fn launch_message(deep_link: Option<&str>) -> String {
    match deep_link {
        Some(url) => format!("LINK:{url}\n"),
        None => "FOCUS\n".to_string(),
    }
}

/// Reads a `launch_message` and hands it to the app.
#[cfg(any(unix, target_os = "windows"))]
fn hear_other_launch(stream: &mut impl std::io::Read, os_tx: &mpsc::UnboundedSender<OsCommand>) {
    let mut buf = String::new();
    if stream.read_to_string(&mut buf).is_ok() {
        let line = buf.trim();
        if let Some(url) = line.strip_prefix("LINK:") {
            let _ = os_tx.send(OsCommand::DeepLink(url.to_string()));
        } else if !line.is_empty() {
            let _ = os_tx.send(OsCommand::Focus);
        }
    }
}

/// Tells the Rooftop that runs, trying for a second: it may still be writing the port it listens on.
#[cfg(target_os = "windows")]
fn notify_running_windows_instance(port_path: &std::path::Path, msg: &str) {
    use std::io::Write;
    use std::net::TcpStream;
    use std::time::Duration;

    for _ in 0..20 {
        if let Ok(raw) = std::fs::read_to_string(port_path) {
            if let Ok(port) = raw.trim().parse::<u16>() {
                if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) {
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                    let _ = stream.write_all(msg.as_bytes());
                    return;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(target_os = "windows")]
fn windows_ipc_port_path() -> PathBuf {
    dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("rooftop-native")
        .join("ipc.port")
}

/// Try to claim the single-instance lock. Returns `None` if an existing instance holds the lock.
#[cfg(unix)]
pub fn acquire_single_instance(
    deep_link: Option<&str>,
    os_tx: mpsc::UnboundedSender<OsCommand>,
) -> Option<SingleInstanceGuard> {
    use std::io::{Seek, SeekFrom, Write};
    use std::os::unix::net::UnixListener;
    use std::time::Duration;

    let lock_path = instance_lock_path();
    let sock_path = instance_socket_path();
    let msg = launch_message(deep_link);

    // 1. Atomic kernel-enforced exclusive lock: two instances can NEVER race or unlink each other's socket.
    let mut lock_file = match try_acquire_instance_lock(&lock_path) {
        Ok(Some(f)) => Some(f),
        Ok(None) => {
            notify_running_unix_instance(&lock_path, &sock_path, &msg);
            return None;
        }
        Err(_) => {
            // Filesystem does not support flock (rare): fall back to checking active IPC socket before binding.
            if std::os::unix::net::UnixStream::connect(&sock_path).is_ok() {
                notify_running_unix_instance(&lock_path, &sock_path, &msg);
                return None;
            }
            None
        }
    };

    // Upgrade compatibility: a pre-upgrade Rooftop instance (which bound the IPC socket before
    // `instance.lock` existed) may still be running. Always probe the existing socket BEFORE
    // unlinking it so launching a new build while an older instance is alive forwards FOCUS/LINK
    // cleanly instead of spawning a duplicate window.
    if let Ok(mut stream) = std::os::unix::net::UnixStream::connect(&sock_path) {
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        let _ = stream.write_all(msg.as_bytes());
        if let Some(ref file) = lock_file {
            let _ = file.unlock();
        }
        return None;
    }

    // We exclusively own the instance lock and no live pre-upgrade socket answered: safe to clear stale socket.
    let _ = std::fs::remove_file(&sock_path);
    let listener = match UnixListener::bind(&sock_path) {
        Ok(l) => l,
        Err(_) => {
            return Some(SingleInstanceGuard {
                sock_path: PathBuf::new(),
                _lock_file: lock_file,
            });
        }
    };

    // Record the exact socket path inside the locked file so secondary launches find it even if
    // `XDG_RUNTIME_DIR` differs between desktop launcher, terminal, and AppImage environments.
    if let Some(f) = lock_file.as_mut() {
        let _ = f.set_len(0);
        let _ = f.seek(SeekFrom::Start(0));
        let _ = writeln!(f, "{}", sock_path.display());
        let _ = f.flush();
    }

    std::thread::Builder::new()
        .name("rooftop-ipc".into())
        .spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                hear_other_launch(&mut stream, &os_tx);
            }
        })
        .ok();

    Some(SingleInstanceGuard {
        sock_path,
        _lock_file: lock_file,
    })
}

/// Whether the installer launched by an update is still replacing the app (`native/tools/installer.nsi`).
#[cfg(target_os = "windows")]
pub fn installer_at_work() -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::OpenMutexW;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    let name: Vec<u16> = "Local\\gg.rooftop.Rooftop.Installing\0".encode_utf16().collect();
    let handle = unsafe { OpenMutexW(SYNCHRONIZE, 0, name.as_ptr()) };
    if handle.is_null() {
        return false;
    }
    unsafe { CloseHandle(handle) };
    true
}

#[cfg(not(target_os = "windows"))]
pub fn installer_at_work() -> bool {
    false
}

#[cfg(target_os = "windows")]
pub fn acquire_single_instance(
    deep_link: Option<&str>,
    os_tx: mpsc::UnboundedSender<OsCommand>,
) -> Option<SingleInstanceGuard> {
    use std::fs::{OpenOptions, TryLockError};
    use std::net::TcpListener;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = "Local\\gg.rooftop.Rooftop.SingleInstance\0"
        .encode_utf16()
        .collect();
    let handle = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
    let port_path = windows_ipc_port_path();
    let already = !handle.is_null() && unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;

    let lock_file = if !already {
        let lock_path = instance_lock_path();
        match OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .ok()
            .map(|f| (f.try_lock(), f))
        {
            Some((Ok(()), f)) => Some(f),
            Some((Err(TryLockError::WouldBlock), _)) => {
                if !handle.is_null() {
                    unsafe {
                        windows_sys::Win32::Foundation::CloseHandle(handle);
                    }
                }
                notify_running_windows_instance(&port_path, &launch_message(deep_link));
                return None;
            }
            _ => None,
        }
    } else {
        None
    };

    if already {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(handle);
        }
        notify_running_windows_instance(&port_path, &launch_message(deep_link));
        return None;
    }

    if let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) {
        if let Ok(addr) = listener.local_addr() {
            let _ = rooftop_core::store::write_atomic_private(&port_path, addr.port().to_string().as_bytes());
        }
        std::thread::Builder::new()
            .name("rooftop-ipc-win".into())
            .spawn(move || {
                for mut stream in listener.incoming().flatten() {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    hear_other_launch(&mut stream, &os_tx);
                }
            })
            .ok();
    }

    Some(SingleInstanceGuard {
        mutex_handle: handle as isize,
        _lock_file: lock_file,
    })
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn acquire_single_instance(
    _deep_link: Option<&str>,
    _os_tx: mpsc::UnboundedSender<OsCommand>,
) -> Option<SingleInstanceGuard> {
    Some(SingleInstanceGuard {})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(unix, target_os = "windows"))]
    #[test]
    fn a_second_launch_hands_its_link_or_comes_forward() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        for deep_link in [Some("rooftop://join/abc"), None] {
            hear_other_launch(&mut launch_message(deep_link).as_bytes(), &tx);
        }
        hear_other_launch(&mut "\n".as_bytes(), &tx);
        assert!(matches!(rx.try_recv(), Ok(OsCommand::DeepLink(url)) if url == "rooftop://join/abc"));
        assert!(matches!(rx.try_recv(), Ok(OsCommand::Focus)));
        assert!(rx.try_recv().is_err());
    }

#[cfg(unix)]
    #[test]
    fn single_instance_kernel_lock_blocks_concurrent_second_instance() {
        let lock_path = std::env::temp_dir().join(format!(
            "rooftop-single-lock-test-{}.lock",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&lock_path);
        let first = try_acquire_instance_lock(&lock_path)
            .expect("first lock attempt should not error")
            .expect("first instance must acquire exclusive lock");
        let second = try_acquire_instance_lock(&lock_path)
            .expect("second lock attempt should not error");
        assert!(
            second.is_none(),
            "second instance must be blocked while first instance holds the kernel lock"
        );
        // Explicitly unlock before closing so a sibling test thread mid-`posix_spawn`/`fork`
        // cannot transiently retain the BSD flock on the duplicated open file description.
        first.unlock().expect("unlock first instance lock");
        drop(first);
        let third = try_acquire_instance_lock(&lock_path)
            .expect("lock after release should not error");
        assert!(
            third.is_some(),
            "lock must be re-acquirable once the previous instance releases it"
        );
        if let Some(f) = third {
            let _ = f.unlock();
        }
        let _ = std::fs::remove_file(&lock_path);
    }

#[cfg(unix)]
    #[test]
    fn single_instance_probing_live_preupgrade_socket_notifies_and_exits() {
        use std::io::Read;
        use std::os::unix::net::UnixListener;

        let sock_path = std::env::temp_dir().join(format!(
            "rooftop-preupgrade-sock-{}.sock",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path).expect("bind mock pre-upgrade socket");
        let sock_clone = sock_path.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept IPC message");
            let mut got = String::new();
            let _ = stream.read_to_string(&mut got);
            got
        });
        let lock_path = std::env::temp_dir().join(format!(
            "rooftop-preupgrade-lock-{}.lock",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&lock_path);
        notify_running_unix_instance(&lock_path, &sock_clone, "FOCUS\n");
        let received = server.join().expect("listener thread");
        assert_eq!(received.trim(), "FOCUS");
        let _ = std::fs::remove_file(&sock_path);
    }
}
