//! What Windows noted of an app that ended without a word. Its « Application » log keeps the crashes our own handler
//! never sees (a fail-fast, a broken heap) and the windows closed because they no longer answered.

/// What the log says of one end of the app: no path, no name of anyone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Noted {
    /// The exception, and the library it came from: « app » for our own file, « other » for what is not a plain name.
    Crash { code: u32, module: String },
    Hung,
    /// The log was read, and says nothing: the app was ended from outside.
    Nothing,
    Unread,
}

const CRASH_EVENT: &str = "1000";
const HANG_EVENT: &str = "1002";

/// What each `<tag>` of an event holds, in order, the empty ones too: older systems do not name them.
fn held<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let close = format!("</{tag}>");
    xml.split(&format!("<{tag}"))
        .skip(1)
        .filter(|rest| rest.starts_with(['>', ' ', '/']))
        .map(|rest| match rest.split_once('>') {
            Some((head, body)) if !head.ends_with('/') => body.split_once(&close).map_or("", |(held, _)| held.trim()),
            _ => "",
        })
        .collect()
}

/// The end of `exe` told by one event, as XML; None for another app's, or another kind of event.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn noted_in(xml: &str, exe: &str) -> Option<Noted> {
    let data = held(xml, "Data");
    if !data.first()?.eq_ignore_ascii_case(exe) {
        return None;
    }
    match *held(xml, "EventID").first()? {
        HANG_EVENT => Some(Noted::Hung),
        // App, its version, its date, module, its version, its date, exception, place, process, paths…
        CRASH_EVENT => {
            let code = data.get(6)?.to_ascii_lowercase();
            let module = data[3].rsplit(['\\', '/']).next()?.to_ascii_lowercase();
            let is_library = [".dll", ".drv"].iter().any(|end| module.ends_with(end))
                && module.len() <= 40
                && module.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
            Some(Noted::Crash {
                code: u32::from_str_radix(code.trim_start_matches("0x"), 16).ok()?,
                // Our own file may have been renamed by its user: only the plain name of a library is told.
                module: if module.eq_ignore_ascii_case(exe) {
                    "app".to_string()
                } else if is_library {
                    module
                } else {
                    "other".to_string()
                },
            })
        }
        _ => None,
    }
}

/// Asks the log for the crashes and hangs of any app between two moments.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn query(from_secs: u64, to_secs: u64) -> Option<String> {
    let at = |secs: u64| {
        let when = chrono::DateTime::from_timestamp(i64::try_from(secs).ok()?, 0)?;
        Some(when.format("%Y-%m-%dT%H:%M:%S.000Z").to_string())
    };
    Some(format!(
        "*[System[Provider[@Name='Application Error' or @Name='Application Hang'] \
         and (EventID={CRASH_EVENT} or EventID={HANG_EVENT}) \
         and TimeCreated[@SystemTime>='{}' and @SystemTime<='{}']]]",
        at(from_secs)?,
        at(to_secs)?,
    ))
}

/// How this app last ended between two moments, by the log of Windows. Slow at times: never on the window's thread.
#[cfg(not(target_os = "windows"))]
pub fn last_end(_from_secs: u64, _to_secs: u64) -> Noted {
    Noted::Unread
}

/// How this app last ended between two moments, by the log of Windows. Slow at times: never on the window's thread.
#[cfg(target_os = "windows")]
pub fn last_end(from_secs: u64, to_secs: u64) -> Noted {
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_ITEMS, GetLastError},
        System::EventLog::{
            EVT_HANDLE, EvtClose, EvtNext, EvtQuery, EvtQueryChannelPath, EvtQueryReverseDirection, EvtRender,
            EvtRenderEventXml,
        },
    };

    /// The newest events looked at, all apps together.
    const MAX_EVENTS: usize = 50;
    const NEXT_WITHIN_MS: u32 = 1_000;

    struct Handle(EVT_HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { EvtClose(self.0) };
        }
    }

    let exe = std::env::current_exe().ok().and_then(|path| Some(path.file_name()?.to_string_lossy().into_owned()));
    let (Some(exe), Some(query)) = (exe, query(from_secs, to_secs)) else {
        return Noted::Unread;
    };
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (channel, query) = (wide("Application"), wide(&query));
    let found = unsafe {
        EvtQuery(0, channel.as_ptr(), query.as_ptr(), EvtQueryChannelPath | EvtQueryReverseDirection)
    };
    if found == 0 {
        return Noted::Unread;
    }
    let found = Handle(found);
    let mut xml = vec![0u16; 16 * 1024];
    for _ in 0..MAX_EVENTS {
        let (mut event, mut count) = (0, 0);
        if unsafe { EvtNext(found.0, 1, &mut event, NEXT_WITHIN_MS, 0, &mut count) } == 0 {
            let is_end = unsafe { GetLastError() } == ERROR_NO_MORE_ITEMS;
            return if is_end { Noted::Nothing } else { Noted::Unread };
        }
        let event = Handle(event);
        let (mut used, mut properties) = (0, 0);
        let size = (xml.len() * 2) as u32;
        let is_read = unsafe {
            EvtRender(0, event.0, EvtRenderEventXml, size, xml.as_mut_ptr().cast(), &mut used, &mut properties)
        } != 0;
        if is_read {
            let len = (used as usize / 2).min(xml.len());
            if let Some(noted) = noted_in(&String::from_utf16_lossy(&xml[..len]), &exe) {
                return noted;
            }
        }
    }
    Noted::Unread
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As Windows 10 writes it: nothing is named.
    const CRASH: &str = "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System>\
        <Provider Name='Application Error'/><EventID Qualifiers='0'>1000</EventID><Level>2</Level>\
        <TimeCreated SystemTime='2026-12-30T20:11:09.123Z'/><EventRecordID>1002</EventRecordID></System><EventData>\
        <Data>Rooftop.exe</Data><Data>3910.0.0.0</Data><Data>6771a2b3</Data><Data>ntdll.dll</Data>\
        <Data>10.0.19041.1</Data><Data>5f0c3a1e</Data><Data>c0000409</Data><Data>000000000009e3f1</Data>\
        <Data>1a2c</Data><Data>01db5af1</Data>\
        <Data>C:\\Users\\Alice\\AppData\\Local\\Programs\\Rooftop\\Rooftop.exe</Data>\
        <Data>C:\\Windows\\SYSTEM32\\ntdll.dll</Data><Data>report</Data><Data></Data><Data/></EventData></Event>";

    #[test]
    fn a_crash_keeps_its_exception_and_its_module_alone() {
        let ntdll = |code| Some(Noted::Crash { code, module: "ntdll.dll".into() });
        assert_eq!(noted_in(CRASH, "rooftop.exe"), ntdll(0xC000_0409));
        assert_eq!(noted_in(CRASH, "Other.exe"), None);
        // As Windows 11 writes it, the version left empty.
        let named = CRASH
            .replace("<Data>Rooftop.exe</Data><Data>3910.0.0.0</Data>", "<Data Name='AppName'>Rooftop.exe</Data><Data Name='AppVersion'/>")
            .replace("<Data>c0000409</Data>", "<Data Name='ExceptionCode'>0xC0000005</Data>");
        assert_eq!(noted_in(&named, "Rooftop.exe"), ntdll(0xC000_0005));
        let module_of = |module: &str, exe: &str| {
            let xml = CRASH.replace("<Data>ntdll.dll</Data>", &format!("<Data>{module}</Data>"));
            match noted_in(&xml.replace("<Data>Rooftop.exe</Data>", &format!("<Data>{exe}</Data>")), exe) {
                Some(Noted::Crash { module, .. }) => module,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(module_of("Rooftop Alice.exe", "Rooftop Alice.exe"), "app");
        assert_eq!(module_of("C:\\Users\\Alice\\NvPresent64.DLL", "Rooftop.exe"), "nvpresent64.dll");
        assert_eq!(module_of("d'Alice.dll", "Rooftop.exe"), "other");
        assert_eq!(module_of("unknown", "Rooftop.exe"), "other");
    }

    #[test]
    fn a_window_that_no_longer_answered_is_hung() {
        let hang = "<Event><System><Provider Name='Application Hang'/><EventID>1002</EventID></System><EventData>\
            <Data>Rooftop.exe</Data><Data>3910.0.0.0</Data><Data>1a2c</Data></EventData></Event>";
        assert_eq!(noted_in(hang, "Rooftop.exe"), Some(Noted::Hung));
        assert_eq!(noted_in(&hang.replace("1002", "1001"), "Rooftop.exe"), None);
    }

    #[test]
    fn an_event_cut_or_of_another_shape_says_nothing() {
        for cut in 0..CRASH.len() {
            if CRASH.is_char_boundary(cut) {
                let _ = noted_in(&CRASH[..cut], "Rooftop.exe");
            }
        }
        for odd in ["", "<Event/>", "<Data>Rooftop.exe</Data>", "<EventID>1000</EventID><Data>Rooftop.exe</Data><Data>1</Data>"] {
            assert_eq!(noted_in(odd, "Rooftop.exe"), None, "{odd}");
        }
    }

    #[test]
    fn only_the_session_before_is_asked_for() {
        let asked = query(1_798_675_200, 1_798_675_260).unwrap();
        assert!(asked.contains("@SystemTime>='2026-12-31T00:00:00.000Z' and @SystemTime<='2026-12-31T00:01:00.000Z'"), "{asked}");
        assert!(asked.contains("(EventID=1000 or EventID=1002)"), "{asked}");
        assert_eq!(query(u64::MAX, 0), None);
    }
}
