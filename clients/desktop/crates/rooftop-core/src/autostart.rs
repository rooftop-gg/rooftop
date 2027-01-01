#[cfg(any(target_os = "linux", target_os = "macos", test))]
use std::fs;
#[cfg(any(target_os = "linux", target_os = "macos", test))]
use std::path::Path;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::path::PathBuf;

#[cfg(any(target_os = "linux", test))]
const LINUX_DESKTOP_NAME: &str = "gg.rooftop.Rooftop.desktop";

#[cfg(any(target_os = "macos", test))]
const MACOS_PLIST_LABEL: &str = "gg.rooftop.desktop";

#[cfg(target_os = "windows")]
const WINDOWS_RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(target_os = "windows")]
const WINDOWS_VALUE_NAME: &str = "Rooftop";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(any(target_os = "linux", test))]
fn escape_desktop_exec(exec_path: &str) -> String {
    let mut out = String::with_capacity(exec_path.len());
    for ch in exec_path.chars() {
        match ch {
            '\r' | '\n' => {}
            '\\' => out.push_str(r"\\"),
            '"' => out.push_str(r#"\""#),
            '$' => out.push_str(r"\$"),
            '`' => out.push_str(r"\`"),
            '%' => out.push_str("%%"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(any(target_os = "linux", test))]
fn format_desktop_entry(exec_path: &str, minimized: bool) -> String {
    let escaped = escape_desktop_exec(exec_path);
    let args = if minimized { " --minimized" } else { "" };
    format!(
        "[Desktop Entry]\n\
Type=Application\n\
Version=1.0\n\
Name=Rooftop\n\
Comment=Voice, chat and up to 4K 120 fps stream with your friends\n\
Comment[fr]=Vocal, chat et partage d'écran jusqu'en 4K 120 images/s entre amis\n\
Exec=\"{escaped}\"{args}\n\
Icon=gg.rooftop.Rooftop\n\
Terminal=false\n\
Categories=Network;Chat;AudioVideo;\n\
StartupWMClass=gg.rooftop.Rooftop\n\
X-GNOME-Autostart-enabled=true\n"
    )
}

#[cfg(any(target_os = "macos", test))]
fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\r' | '\n' => {}
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(any(target_os = "macos", test))]
fn format_launch_agent_plist(exec_path: &str, minimized: bool) -> String {
    let escaped = escape_xml(exec_path);
    let min_arg = if minimized {
        "\n        <string>--minimized</string>"
    } else {
        ""
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
{i}<key>Label</key>\n\
{i}<string>{MACOS_PLIST_LABEL}</string>\n\
{i}<key>ProgramArguments</key>\n\
{i}<array>\n\
{i}{i}<string>{escaped}</string>{min_arg}\n\
{i}</array>\n\
{i}<key>RunAtLoad</key>\n\
{i}<true/>\n\
{i}<key>KeepAlive</key>\n\
{i}<false/>\n\
</dict>\n\
</plist>\n",
        i = "    "
    )
}

#[cfg(any(target_os = "windows", test))]
fn format_windows_run_command(exec_path: &str, minimized: bool) -> String {
    if minimized {
        format!("\"{exec_path}\" --minimized")
    } else {
        format!("\"{exec_path}\"")
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn atomic_write_file(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "autostart path has no parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("create autostart dir: {e}"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("rooftop");
    let tmp = parent.join(format!(".{name}.{}.tmp", std::process::id()));
    fs::write(&tmp, content).map_err(|e| format!("write autostart tmp: {e}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("rename autostart file: {err}"));
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn remove_if_exists(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove autostart file: {e}")),
    }
}

#[cfg(target_os = "linux")]
fn linux_desktop_path() -> Result<PathBuf, String> {
    let config_dir = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::config_dir)
        .ok_or_else(|| "unable to resolve XDG config directory".to_string())?;
    Ok(config_dir.join("autostart").join(LINUX_DESKTOP_NAME))
}

#[cfg(target_os = "linux")]
fn linux_exec_path() -> Result<String, String> {
    if let Some(appimage) = std::env::var("APPIMAGE").ok().filter(|s| !s.is_empty()) {
        return Ok(appimage);
    }
    let exe = std::env::current_exe().map_err(|e| format!("resolve current_exe: {e}"))?;
    Ok(exe.to_string_lossy().into_owned())
}

#[cfg(target_os = "linux")]
pub fn set_enabled_with_options(enabled: bool, minimized: bool) -> Result<(), String> {
    let path = linux_desktop_path()?;
    if enabled {
        let exec = linux_exec_path()?;
        atomic_write_file(&path, &format_desktop_entry(&exec, minimized))
    } else {
        remove_if_exists(&path)
    }
}

#[cfg(target_os = "linux")]
pub fn is_enabled() -> bool {
    linux_desktop_path().map(|p| p.exists()).unwrap_or(false)
}

#[cfg(any(target_os = "linux", test))]
fn desktop_entry_has_minimized(body: &str) -> bool {
    body.lines()
        .find(|l| l.starts_with("Exec="))
        .is_some_and(|l| l.split_whitespace().any(|tok| tok == "--minimized"))
}

#[cfg(any(target_os = "macos", test))]
fn plist_has_minimized(body: &str) -> bool {
    body.contains("<string>--minimized</string>")
}

#[cfg(target_os = "linux")]
pub fn is_minimized() -> bool {
    linux_desktop_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .is_some_and(|body| desktop_entry_has_minimized(&body))
}

#[cfg(target_os = "macos")]
fn macos_plist_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "unable to resolve home directory".to_string())?;
    Ok(home
        .join("Library")
        .join("LaunchAgents")
        .join(format!("{MACOS_PLIST_LABEL}.plist")))
}

#[cfg(target_os = "macos")]
pub fn set_enabled_with_options(enabled: bool, minimized: bool) -> Result<(), String> {
    let path = macos_plist_path()?;
    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("resolve current_exe: {e}"))?;
        let raw = exe.to_string_lossy().into_owned();
        let exec = if raw.starts_with("/Volumes/") || raw.contains("AppTranslocation") {
            let installed = PathBuf::from("/Applications/Rooftop.app/Contents/MacOS/Rooftop");
            if installed.exists() {
                installed.to_string_lossy().into_owned()
            } else {
                raw
            }
        } else {
            raw
        };
        atomic_write_file(&path, &format_launch_agent_plist(&exec, minimized))
    } else {
        remove_if_exists(&path)
    }
}

#[cfg(target_os = "macos")]
pub fn is_enabled() -> bool {
    macos_plist_path().map(|p| p.exists()).unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub fn is_minimized() -> bool {
    macos_plist_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .is_some_and(|body| plist_has_minimized(&body))
}

#[cfg(target_os = "windows")]
pub fn set_enabled_with_options(enabled: bool, minimized: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("resolve current_exe: {e}"))?;
        let quoted = format_windows_run_command(&exe.to_string_lossy(), minimized);
        let status = Command::new("reg")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "add",
                WINDOWS_RUN_KEY,
                "/v",
                WINDOWS_VALUE_NAME,
                "/t",
                "REG_SZ",
                "/d",
                &quoted,
                "/f",
            ])
            .output()
            .map(|o| o.status)
            .map_err(|e| format!("reg add failed: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("reg add exited with {status}"))
        }
    } else {
        if !is_enabled() {
            return Ok(());
        }
        let status = Command::new("reg")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["delete", WINDOWS_RUN_KEY, "/v", WINDOWS_VALUE_NAME, "/f"])
            .output()
            .map(|o| o.status)
            .map_err(|e| format!("reg delete failed: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("reg delete exited with {status}"))
        }
    }
}

#[cfg(target_os = "windows")]
pub fn is_enabled() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    Command::new("reg")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["query", WINDOWS_RUN_KEY, "/v", WINDOWS_VALUE_NAME])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
pub fn is_minimized() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    Command::new("reg")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["query", WINDOWS_RUN_KEY, "/v", WINDOWS_VALUE_NAME])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .is_some_and(|o| String::from_utf8_lossy(&o.stdout).contains("--minimized"))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub fn set_enabled_with_options(_enabled: bool, _minimized: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub fn is_enabled() -> bool {
    false
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub fn is_minimized() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_entry_escapes_xdg_chars() {
        let entry = format_desktop_entry("/opt/My Apps/Rooftop\\a\"b$c`d%e\n/rooftop", false);
        assert!(entry.contains("Type=Application\n"));
        assert!(entry.contains("Version=1.0\n"));
        assert!(entry.contains("Exec=\"/opt/My Apps/Rooftop\\\\a\\\"b\\$c\\`d%%e/rooftop\"\n"));
        assert!(entry.contains("X-GNOME-Autostart-enabled=true\n"));

        let min_entry = format_desktop_entry("/usr/bin/rooftop", true);
        assert!(min_entry.contains("Exec=\"/usr/bin/rooftop\" --minimized\n"));
        assert!(!desktop_entry_has_minimized(&entry));
        assert!(desktop_entry_has_minimized(&min_entry));
    }

    #[test]
    fn macos_plist_escapes_xml_chars() {
        let plist = format_launch_agent_plist("/Applications/Rooftop & Co <1>\"'/Rooftop", false);
        assert!(plist.contains("<string>gg.rooftop.desktop</string>"));
        assert!(plist.contains("<string>/Applications/Rooftop &amp; Co &lt;1&gt;&quot;&apos;/Rooftop</string>"));
        assert!(!plist.contains("--minimized"));
        assert!(plist.contains("<key>RunAtLoad</key>\n    <true/>"));
        assert!(plist.contains("<key>KeepAlive</key>\n    <false/>"));

        let min_plist = format_launch_agent_plist("/Applications/Rooftop.app/Contents/MacOS/Rooftop", true);
        assert!(min_plist.contains("<string>--minimized</string>"));
        assert!(!plist_has_minimized(&plist));
        assert!(plist_has_minimized(&min_plist));
    }

    #[test]
    fn windows_run_command_formats_minimized_flag() {
        assert_eq!(
            format_windows_run_command(r"C:\Program Files\Rooftop\rooftop.exe", false),
            r#""C:\Program Files\Rooftop\rooftop.exe""#
        );
        assert_eq!(
            format_windows_run_command(r"C:\Program Files\Rooftop\rooftop.exe", true),
            r#""C:\Program Files\Rooftop\rooftop.exe" --minimized"#
        );
    }

    #[test]
    fn atomic_write_and_remove_roundtrip() {
        let dir = std::env::temp_dir().join(format!("rooftop-native-autostart-{}", std::process::id()));
        let file = dir.join("autostart").join(LINUX_DESKTOP_NAME);
        let _ = fs::remove_dir_all(&dir);

        assert!(!file.exists());
        atomic_write_file(&file, &format_desktop_entry("/usr/bin/rooftop", true)).unwrap();
        assert!(file.exists());
        let body = fs::read_to_string(&file).unwrap();
        assert!(body.contains("Exec=\"/usr/bin/rooftop\" --minimized"));

        remove_if_exists(&file).unwrap();
        assert!(!file.exists());
        // Idempotent second removal
        remove_if_exists(&file).unwrap();

        let _ = fs::remove_dir_all(&dir);
    }
}
