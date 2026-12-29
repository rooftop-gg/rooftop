//! The text Windows wants for a notification. Built on every system so that its tests run everywhere.

use super::{DesktopNotifyCategory, DesktopNotifyOpts, DesktopNotifyUrgency, avatar::fnv1a64};

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

/// Normalize a notification tag for WinRT ToastNotification (max 64 chars, deterministic).
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(super) fn windows_toast_tag(tag: &str) -> String {
    let clean: String = tag
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.len() <= 48 && !clean.is_empty() {
        clean
    } else {
        let prefix: String = clean.chars().take(40).collect();
        format!("{prefix}-{:016x}", fnv1a64(tag.as_bytes()))
    }
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn path_to_file_uri(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut encoded = String::with_capacity(raw.len() + 8);
    encoded.push_str(if raw.starts_with('/') { "file://" } else { "file:///" });
    for ch in raw.chars() {
        match ch {
            ' ' => encoded.push_str("%20"),
            '%' => encoded.push_str("%25"),
            '#' => encoded.push_str("%23"),
            '?' => encoded.push_str("%3F"),
            '"' => encoded.push_str("%22"),
            '<' => encoded.push_str("%3C"),
            '>' => encoded.push_str("%3E"),
            c => encoded.push(c),
        }
    }
    encoded
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(super) fn build_windows_toast_xml(title: &str, body: &str, opts: &DesktopNotifyOpts) -> String {
    let t = xml_escape(if title.trim().is_empty() { "Rooftop" } else { title });
    let b = xml_escape(if body.trim().is_empty() { "New message" } else { body });
    let open = xml_escape(opts.open_label.as_deref().unwrap_or("Open"));
    let is_call = matches!(opts.category, DesktopNotifyCategory::Call)
        && matches!(opts.urgency, DesktopNotifyUrgency::Critical);
    let scenario = if is_call {
        " scenario=\"incomingCall\""
    } else {
        ""
    };
    let logo = opts
        .avatar_path
        .as_deref()
        .map(|p| {
            format!(
                "<image placement=\"appLogoOverride\" hint-crop=\"circle\" src=\"{}\"/>",
                xml_escape(&path_to_file_uri(p))
            )
        })
        .unwrap_or_default();
    let audio = if opts.suppress_os_sound {
        "<audio silent=\"true\"/>"
    } else {
        "<audio src=\"ms-winsoundevent:Notification.Default\"/>"
    };
    format!(
        "<toast{scenario}><visual><binding template=\"ToastGeneric\">{logo}<text>{t}</text><text>{b}</text></binding></visual><actions><action content=\"{open}\" arguments=\"default\" activationType=\"foreground\"/></actions>{audio}</toast>"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn windows_toast_tag_is_bounded_and_sanitized() {
        assert_eq!(windows_toast_tag("dm:u-123"), "dm:u-123");
        let long = format!("mention:{}", "a".repeat(80));
        let tag = windows_toast_tag(&long);
        assert!(tag.len() <= 64);
        assert_eq!(tag, windows_toast_tag(&long));
        assert_ne!(tag, windows_toast_tag(&format!("mention:{}b", "a".repeat(79))));
        assert!(!windows_toast_tag("a/b c\"d").contains(['/', ' ', '"']));
    }

#[test]
    fn windows_toast_xml_escapes_and_includes_circular_avatar() {
        let opts = DesktopNotifyOpts {
            urgency: DesktopNotifyUrgency::Normal,
            category: DesktopNotifyCategory::Message,
            suppress_os_sound: true,
            replace_tag: Some("dm:1".into()),
            space_url: None,
            open_label: Some("Open".into()),
            avatar_path: Some(std::path::PathBuf::from(r"C:\Users\A B\av#1.png")),
            msg_id: None,
        };
        let xml = build_windows_toast_xml("A & <B>", "hi \"there\"", &opts);
        assert!(xml.contains("<text>A &amp; &lt;B&gt;</text>"));
        assert!(xml.contains("<text>hi &quot;there&quot;</text>"));
        assert!(xml.contains("placement=\"appLogoOverride\" hint-crop=\"circle\""));
        assert!(xml.contains("file:///C:/Users/A%20B/av%231.png"));
        assert!(xml.contains("<audio silent=\"true\"/>"));
        assert!(!xml.contains("incomingCall"));

        let call_opts = DesktopNotifyOpts {
            urgency: DesktopNotifyUrgency::Critical,
            category: DesktopNotifyCategory::Call,
            ..Default::default()
        };
        let call_xml = build_windows_toast_xml("Heri", "calling", &call_opts);
        assert!(call_xml.contains("scenario=\"incomingCall\""));
    }
}
