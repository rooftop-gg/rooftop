//! Is a window a game.

/// Apps that fill the screen without being games (videos, slides, browsers, tools).
const NOT_GAMES: &[&str] = &[
    "chrome", "chromium", "firefox", "brave", "msedge", "microsoft edge", "opera", "vivaldi",
    "safari", "vlc", "mpv", "celluloid", "totem", "quicktime", "media player", "netflix",
    "youtube", "code", "visual studio", "cursor", "zed", "jetbrains", "terminal", "konsole",
    "kitty", "alacritty", "wezterm", "ghostty", "explorer", "finder", "nautilus", "dolphin",
    "nemo", "thunar", "libreoffice", "powerpnt", "powerpoint", "keynote", "winword", "excel",
    "acrobat", "obs", "discord", "slack", "teams", "zoom", "spotify", "blender", "gimp", "krita",
    "photoshop", "claude",
];

/// Launchers and helpers living in game folders that are not the game itself.
const GAME_FOLDER_HELPERS: &[&str] = &[
    "launcher", "battle.net", "steamwebhelper", "steam.exe", "galaxyclient", "epicgames",
    "easyanticheat", "crashreport",
];

/// Folders where stores install games.
const GAME_FOLDERS: &[&str] = &[
    "steamapps", "epic games", "riot games", "xboxgames", "gog galaxy", "gog games", "ea games",
    "ubisoft game launcher", "/games/", "\\games\\",
];

/// Simple game guess, nothing installed: a Steam window class (`steam_app_<id>`, Linux/Proton),
/// an executable inside a store's game folder, or a window covering its whole monitor that is not
/// a browser, player or tool. `exe_hint` is the process command line (Linux) or image path (Windows).
pub fn looks_like_game(app_name: &str, exe_hint: &str, fills_monitor: bool) -> bool {
    let app = app_name.to_ascii_lowercase();
    let exe = exe_hint.to_ascii_lowercase();
    if app.starts_with("steam_app_") {
        return true;
    }
    let helper = GAME_FOLDER_HELPERS
        .iter()
        .any(|h| exe.contains(h) || app.contains(h));
    if helper {
        return false;
    }
    if GAME_FOLDERS.iter().any(|f| exe.contains(f)) {
        return true;
    }
    // The program itself, its file name without extension: up to `.exe` when there is one (a Windows
    // path has spaces), else the first word of a command line.
    let program = exe
        .split_once(".exe")
        .map_or_else(|| exe.split_whitespace().next().unwrap_or(""), |(path, _)| path);
    let program = program.rsplit(['/', '\\']).next().unwrap_or("");
    // Short names (`obs`, `mpv`, `code`) must match whole, so `Codename` or `Mobster` stay games.
    let names_it = |name: &str, n: &str| {
        if n.len() <= 4 {
            name == n || name.split([' ', '-', '_', '.']).any(|w| w == n)
        } else {
            name.contains(n)
        }
    };
    let tool = NOT_GAMES
        .iter()
        .any(|n| names_it(&app, n) || names_it(program, n));
    fills_monitor && !tool
}

/// What `looks_like_game` reads about a process: its command line on Linux (a Proton game runs as
/// `wine …/steamapps/common/<Game>/<game>.exe`), its image path on Windows, nothing on macOS.
pub(super) fn process_exe_hint(pid: u32) -> String {
    #[cfg(target_os = "linux")]
    {
        std::fs::read(format!("/proc/{pid}/cmdline"))
            .map(|raw| String::from_utf8_lossy(&raw).replace('\0', " "))
            .unwrap_or_default()
    }
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        };
        use windows::core::PWSTR;
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if ok {
                String::from_utf16_lossy(&buf[..(len as usize).min(buf.len())])
            } else {
                String::new()
            }
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = pid;
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_guess_reads_steam_class_store_folders_and_fullscreen() {
        assert!(looks_like_game("steam_app_1172470", "", false));
        assert!(looks_like_game(
            "valheim.x86_64",
            "/home/a/.local/share/Steam/steamapps/common/Valheim/valheim.x86_64",
            false
        ));
        assert!(looks_like_game(
            "VALORANT",
            "C:\\Riot Games\\VALORANT\\live\\VALORANT-Win64-Shipping.exe",
            false
        ));
        assert!(looks_like_game("Hades", "", true), "an unknown app filling its monitor");
        assert!(!looks_like_game("firefox", "/usr/lib/firefox/firefox", true), "a fullscreen video");
        assert!(!looks_like_game("Visual Studio Code", "C:\\Code\\Code.exe", true));
        assert!(!looks_like_game(
            "Riot Client",
            "C:\\Riot Games\\Riot Client\\RiotClientServices.exe --launcher",
            false
        ));
        assert!(!looks_like_game("Steam", "C:\\Program Files\\Steam\\steam.exe", true));
        assert!(!looks_like_game("Notes", "", false));
    }

    /// Windows gives the program's whole path, spaces included: only its first word was read
    /// (« C:\Program »), so a tool known by its file name passed for a game in full screen.
    #[test]
    fn a_tool_in_a_folder_with_spaces_is_not_a_game() {
        let gimp = "C:\\Program Files\\GIMP 2\\bin\\gimp-2.10.exe";
        assert!(!looks_like_game("GNU Image Manipulation Program", gimp, true));
        let slides = "C:\\Program Files (x86)\\Microsoft Office\\root\\Office16\\POWERPNT.EXE";
        assert!(!looks_like_game("Diaporama", slides, true));
        assert!(!looks_like_game("Diaporama", &format!("\"{slides}\" /s deck.pptx"), true));
        assert!(looks_like_game("Hades", "C:\\Program Files\\Super Giant\\Hades.exe", true));
        assert!(looks_like_game("Codename", "C:\\Program Files\\Codename X\\Codename.exe", true));
    }
}
