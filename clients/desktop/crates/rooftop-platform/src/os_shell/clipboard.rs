//! The formatted text (HTML) of the clipboard.

/// Read HTML (`text/html` / `CF_HTML` / `public.html`) from the OS clipboard if present.
/// Returns `None` quickly if the clipboard has no HTML representation or on timeout.
pub fn read_clipboard_html() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        fn run_cmd_with_timeout(
            program: &str,
            args: &[&str],
            timeout: std::time::Duration,
        ) -> Option<String> {
            use std::io::Read;
            let mut child = std::process::Command::new(program)
                .args(args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok()?;
            let mut stdout = child.stdout.take()?;
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = (&mut stdout).take(4 * 1024 * 1024).read_to_end(&mut buf);
                let _ = tx.send(buf);
            });
            let start = std::time::Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if !status.success() {
                            return None;
                        }
                        let rem = timeout.saturating_sub(start.elapsed());
                        let buf = rx
                            .recv_timeout(rem.max(std::time::Duration::from_millis(20)))
                            .ok()?;
                        return String::from_utf8(buf).ok().filter(|s| !s.is_empty());
                    }
                    Ok(None) => {
                        if start.elapsed() >= timeout {
                            let _ = child.kill();
                            let _ = child.wait();
                            return None;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return None;
                    }
                }
            }
        }

        let timeout = std::time::Duration::from_millis(150);
        if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
            && let Some(html) = run_cmd_with_timeout(
                "wl-paste",
                &["--no-newline", "--type", "text/html"],
                timeout,
            )
        {
            return Some(html);
        }
        if std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty()) {
            return run_cmd_with_timeout(
                "xclip",
                &["-o", "-selection", "clipboard", "-t", "text/html"],
                timeout,
            );
        }
        None
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "user32")]
        unsafe extern "system" {
            fn RegisterClipboardFormatW(lpsz_format: *const u16) -> u32;
            fn OpenClipboard(hwnd_new_owner: isize) -> i32;
            fn CloseClipboard() -> i32;
            fn GetClipboardData(u_format: u32) -> isize;
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GlobalLock(h_mem: isize) -> *const u8;
            fn GlobalUnlock(h_mem: isize) -> i32;
            fn GlobalSize(h_mem: isize) -> usize;
        }

        struct ClipboardGuard;
        impl Drop for ClipboardGuard {
            fn drop(&mut self) {
                unsafe {
                    CloseClipboard();
                }
            }
        }

        let wide: Vec<u16> = OsStr::new("HTML Format")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let fmt = RegisterClipboardFormatW(wide.as_ptr());
            if fmt == 0 || OpenClipboard(0) == 0 {
                return None;
            }
            let _guard = ClipboardGuard;
            let handle = GetClipboardData(fmt);
            if handle == 0 {
                return None;
            }
            let size = GlobalSize(handle).min(4 * 1024 * 1024);
            if size == 0 {
                return None;
            }
            let ptr = GlobalLock(handle);
            if ptr.is_null() {
                return None;
            }
            let raw = std::slice::from_raw_parts(ptr, size);
            let len = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
            let html = String::from_utf8_lossy(&raw[..len]).into_owned();
            GlobalUnlock(handle);
            (!html.is_empty()).then_some(html)
        }
    }

    #[cfg(target_os = "macos")]
    {
        use objc2::{class, msg_send, runtime::AnyObject};
        use objc2_foundation::NSString;
        use std::ffi::{CStr, c_char};
        unsafe {
            let pb: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
            if pb.is_null() {
                return None;
            }
            let pb_type = NSString::from_str("public.html");
            let html_ns: *mut AnyObject = msg_send![pb, stringForType: &*pb_type];
            if html_ns.is_null() {
                return None;
            }
            let cstr: *const c_char = msg_send![html_ns, UTF8String];
            if cstr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(cstr).to_string_lossy().into_owned();
            (!s.is_empty()).then_some(s)
        }
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        None
    }
}
