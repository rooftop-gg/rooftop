//! Does the computer use a light theme.

/// Detect whether the host OS prefers light mode (`prefers-color-scheme: light`), cached once at startup.
pub fn detect_system_light_theme() -> bool {
    static LIGHT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *LIGHT.get_or_init(|| {
        #[cfg(target_os = "linux")]
        {
            if let Ok(out) = std::process::Command::new("gsettings")
                .args(["get", "org.gnome.desktop.interface", "color-scheme"])
                .output()
            {
                let s = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
                if s.contains("prefer-light") {
                    return true;
                }
                if s.contains("prefer-dark") {
                    return false;
                }
            }
            if let Ok(out) = std::process::Command::new("gsettings")
                .args(["get", "org.gnome.desktop.interface", "gtk-theme"])
                .output()
            {
                let s = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
                if !s.is_empty() && !s.contains("dark") {
                    return true;
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            if let Ok(out) = std::process::Command::new("defaults")
                .args(["read", "-g", "AppleInterfaceStyle"])
                .output()
            {
                return !out.status.success();
            }
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            if let Ok(out) = std::process::Command::new("reg")
                .creation_flags(CREATE_NO_WINDOW)
                .args([
                    "query",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                    "/v",
                    "AppsUseLightTheme",
                ])
                .output()
            {
                let s = String::from_utf8_lossy(&out.stdout);
                if s.contains("0x1") {
                    return true;
                }
            }
        }
        false
    })
}
