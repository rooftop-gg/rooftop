//! How the computer knows Rooftop: its icons, its menu entry, and rooftop:// links.

#[cfg(target_os = "linux")]
const LINUX_APP_ICONS: &[(&str, &[u8])] = &[
    ("32x32", include_bytes!("../../../../../../resources/icons/32x32.png")),
    ("48x48", include_bytes!("../../../../../../resources/icons/48x48.png")),
    ("64x64", include_bytes!("../../../../../../resources/icons/64x64.png")),
    ("128x128", include_bytes!("../../../../../../resources/icons/128x128.png")),
    ("256x256", include_bytes!("../../../../../../resources/icons/256x256.png")),
    ("512x512", include_bytes!("../../../../../../resources/icons/512x512.png")),
];

pub(super) const APP_WINDOW_ICON_PNG: &[u8] = include_bytes!("../../../../../../resources/icons/256x256.png");

/// Decode the official bundled Rooftop icon for GPUI's `WindowOptions::icon`
/// (Wayland `xdg_toplevel_icon_v1` and X11 `_NET_WM_ICON`).
pub fn app_window_icon() -> Option<std::sync::Arc<image::RgbaImage>> {
    image::load_from_memory(APP_WINDOW_ICON_PNG)
        .ok()
        .map(|img| std::sync::Arc::new(img.to_rgba8()))
}

#[cfg(target_os = "linux")]
fn write_if_changed(path: &std::path::Path, bytes: &[u8]) {
    if std::fs::read(path).map(|cur| cur == bytes).unwrap_or(false) {
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        let tmp = parent.join(format!(
            ".{}.{}.tmp",
            path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
            std::process::id()
        ));
        if std::fs::write(&tmp, bytes).is_ok() {
            if std::fs::rename(&tmp, path).is_ok() {
                return;
            }
            let _ = std::fs::remove_file(&tmp);
        }
    }
    let _ = std::fs::write(path, bytes);
}

#[cfg(target_os = "linux")]
fn install_linux_desktop_and_icons_sync() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exec_path = std::env::var("APPIMAGE").unwrap_or_else(|_| exe.display().to_string());
    let Some(data_dir) = dirs::data_local_dir() else {
        return;
    };
    let hicolor = data_dir.join("icons").join("hicolor");
    for (sz, png_bytes) in LINUX_APP_ICONS {
        let dir = hicolor.join(sz).join("apps");
        write_if_changed(&dir.join("gg.rooftop.Rooftop.png"), png_bytes);
        if *sz == "256x256" || *sz == "512x512" {
            write_if_changed(&dir.join("rooftop.png"), png_bytes);
        }
    }
    let icon_512 = hicolor
        .join("512x512")
        .join("apps")
        .join("gg.rooftop.Rooftop.png");
    let icon_value = if icon_512.exists() {
        icon_512.display().to_string()
    } else {
        "gg.rooftop.Rooftop".to_string()
    };
    let apps_dir = data_dir.join("applications");
    let _ = std::fs::create_dir_all(&apps_dir);
    let desktop_file = apps_dir.join("gg.rooftop.Rooftop.desktop");
    let escaped = exec_path.replace('\\', "\\\\").replace('"', "\\\"");
    let body = format!(
        "[Desktop Entry]\nType=Application\nName=Rooftop\nExec=\"{escaped}\" %U\nIcon={icon_value}\nCategories=Network;Chat;AudioVideo;Game;\nStartupWMClass=gg.rooftop.Rooftop\nMimeType=x-scheme-handler/rooftop;\nTerminal=false\n"
    );
    write_if_changed(&desktop_file, body.as_bytes());
}

/// Ensure the `rooftop://` custom URL protocol handler is registered with the OS at runtime
/// (matches `electron/main.ts:settleIn()`). On Linux, the `.desktop` entry and official hicolor
/// icons are written synchronously before window creation so Wayland/X11 docks resolve the icon
/// immediately; slow external commands (`xdg-mime`, icon cache) stay on a background thread.
pub fn ensure_protocol_registered() {
    #[cfg(target_os = "linux")]
    install_linux_desktop_and_icons_sync();

    std::thread::Builder::new()
        .name("rooftop-proto-reg".into())
        .spawn(|| {
            let Ok(exe) = std::env::current_exe() else {
                return;
            };
            #[cfg(target_os = "linux")]
            {
                let _ = exe;
                let _ = std::process::Command::new("xdg-mime")
                    .args([
                        "default",
                        "gg.rooftop.Rooftop.desktop",
                        "x-scheme-handler/rooftop",
                    ])
                    .output();
                if let Some(data_dir) = dirs::data_local_dir() {
                    let hicolor = data_dir.join("icons").join("hicolor");
                    let _ = std::process::Command::new("gtk-update-icon-cache")
                        .args(["-q", "-t", "-f"])
                        .arg(&hicolor)
                        .output();
                }
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                let exe_s = exe.display().to_string();
                let cmd_val = format!("\"{exe_s}\" \"%1\"");
                let icon_val = format!("{exe_s},0");
                let _ = std::process::Command::new("reg")
                    .creation_flags(CREATE_NO_WINDOW)
                    .args(["add", r"HKCU\Software\Classes\rooftop", "/ve", "/d", "URL:Rooftop Protocol", "/f"])
                    .output();
                let _ = std::process::Command::new("reg")
                    .creation_flags(CREATE_NO_WINDOW)
                    .args(["add", r"HKCU\Software\Classes\rooftop", "/v", "URL Protocol", "/d", "", "/f"])
                    .output();
                let _ = std::process::Command::new("reg")
                    .creation_flags(CREATE_NO_WINDOW)
                    .args(["add", r"HKCU\Software\Classes\rooftop\DefaultIcon", "/ve", "/d", &icon_val, "/f"])
                    .output();
                let _ = std::process::Command::new("reg")
                    .creation_flags(CREATE_NO_WINDOW)
                    .args(["add", r"HKCU\Software\Classes\rooftop\shell\open\command", "/ve", "/d", &cmd_val, "/f"])
                    .output();
            }
            #[cfg(target_os = "macos")]
            {
                let _ = exe;
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn bundled_app_icon_decodes_to_rgba() {
        let icon = app_window_icon().expect("bundled 256x256 icon should decode");
        assert_eq!(icon.dimensions(), (256, 256));
    }
}
