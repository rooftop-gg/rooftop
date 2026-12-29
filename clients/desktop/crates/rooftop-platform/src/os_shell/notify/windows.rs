//! Notifications on Windows: one thread keeps them, shows them and takes them away.

use super::{
    DesktopNotifyOpts,
    toast_xml::{build_windows_toast_xml, windows_toast_tag},
};
use crate::os_shell::{OS_CMD_TX, OsCommand, registration::APP_WINDOW_ICON_PNG};

const WINDOWS_AUMID: &str = "gg.rooftop.Rooftop";

pub(super) fn ensure_windows_aumid() {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
        use windows::core::PCWSTR;

        let wide = |s: &str| -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
        };

        let aumid_w = wide(WINDOWS_AUMID);
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(PCWSTR(aumid_w.as_ptr()));
        }

        // Write embedded PNG icon to %LOCALAPPDATA%\Rooftop\toast-icon.png so Windows 10/11 Toasts show Rooftop's icon.
        let icon_uri = dirs::data_local_dir().and_then(|base| {
            let dir = base.join("Rooftop");
            let path = dir.join("toast-icon.png");
            if std::fs::read(&path).map(|cur| cur == APP_WINDOW_ICON_PNG).unwrap_or(false) {
                return Some(path.display().to_string());
            }
            std::fs::create_dir_all(&dir).ok()?;
            std::fs::write(&path, APP_WINDOW_ICON_PNG).ok()?;
            Some(path.display().to_string())
        });

        // Register HKCU\Software\Classes\AppUserModelId\gg.rooftop.Rooftop so WinRT ToastNotificationManager
        // never silently drops notifications for unpackaged desktop installs.
        const HKEY_CURRENT_USER: isize = -2_147_483_647isize; // 0xFFFF_FFFF_8000_0001 on x64, 0x8000_0001 on x86
        const KEY_SET_VALUE: u32 = 0x0002;
        const REG_SZ: u32 = 1;
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn RegCreateKeyExW(
                hkey: isize,
                lp_sub_key: *const u16,
                reserved: u32,
                lp_class: *const u16,
                dw_options: u32,
                sam_desired: u32,
                lp_security_attributes: *const core::ffi::c_void,
                phk_result: *mut isize,
                lpdw_disposition: *mut u32,
            ) -> i32;
            fn RegSetValueExW(
                hkey: isize,
                lp_value_name: *const u16,
                reserved: u32,
                dw_type: u32,
                lp_data: *const u8,
                cb_data: u32,
            ) -> i32;
            fn RegCloseKey(hkey: isize) -> i32;
        }
        let subkey = wide("Software\\Classes\\AppUserModelId\\gg.rooftop.Rooftop");
        let mut hkey: isize = 0;
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                core::ptr::null(),
                0,
                KEY_SET_VALUE,
                core::ptr::null(),
                &mut hkey,
                core::ptr::null_mut(),
            )
        };
        if rc == 0 && hkey != 0 {
            let set_sz = |name: &str, val: &str| {
                let n = wide(name);
                let v = wide(val);
                unsafe {
                    RegSetValueExW(
                        hkey,
                        n.as_ptr(),
                        0,
                        REG_SZ,
                        v.as_ptr() as *const u8,
                        (v.len() * 2) as u32,
                    );
                }
            };
            set_sz("DisplayName", "Rooftop");
            if let Some(ref icon_path) = icon_uri {
                set_sz("IconUri", icon_path);
            } else if let Ok(exe) = std::env::current_exe() {
                set_sz("IconUri", &exe.display().to_string());
            }
            unsafe {
                RegCloseKey(hkey);
            }
        } else {
            rooftop_core::diag::log(format!("windows aumid registry setup returned rc={rc}"));
        }
    });
}

const WINDOWS_TOAST_GROUP: &str = "rooftop";

const ACTIVE_WIN_TOASTS_MAX: usize = 64;

pub(super) enum WinToastCmd {
    Show {
        title: String,
        body: String,
        target: Option<(bool, String)>,
        opts: DesktopNotifyOpts,
        ack: Option<std::sync::mpsc::SyncSender<Result<(), String>>>,
    },
    Dismiss(String),
}

/// Single dedicated MTA thread that owns live `ToastNotification` COM references so WinRT `Activated`
/// click callbacks stay alive (including in Action Center) while serializing Show/Dismiss in FIFO order.
pub(super) fn windows_toast_sender() -> &'static std::sync::mpsc::Sender<WinToastCmd> {
    static TX: std::sync::OnceLock<std::sync::mpsc::Sender<WinToastCmd>> = std::sync::OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<WinToastCmd>();
        let _ = std::thread::Builder::new()
            .name("rooftop-win-toast".into())
            .spawn(move || {
                use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
                ensure_windows_aumid();
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                let mut active: std::collections::VecDeque<(
                    Option<String>,
                    windows::UI::Notifications::ToastNotification,
                )> = std::collections::VecDeque::new();
                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        WinToastCmd::Show {
                            title,
                            body,
                            target,
                            opts,
                            ack,
                        } => {
                            let res = show_windows_toast_on_mta(
                                &title,
                                &body,
                                target,
                                &opts,
                                &mut active,
                            );
                            if let Some(ch) = ack {
                                let _ = ch.try_send(res);
                            } else if let Err(err) = res {
                                rooftop_core::diag::log(format!("notify_desktop failed (windows): {err}"));
                            }
                        }
                        WinToastCmd::Dismiss(tag) => {
                            active.retain(|(t, _)| t.as_deref() != Some(tag.as_str()));
                            dismiss_windows_tag_on_mta(&tag);
                        }
                    }
                }
            });
        tx
    })
}

fn show_windows_toast_on_mta(
    title: &str,
    body: &str,
    target: Option<(bool, String)>,
    opts: &DesktopNotifyOpts,
    active: &mut std::collections::VecDeque<(
        Option<String>,
        windows::UI::Notifications::ToastNotification,
    )>,
) -> Result<(), String> {
    use windows::{
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    use windows_core::{HSTRING, IInspectable};

    let xml = build_windows_toast_xml(title, body, opts);
    let doc = XmlDocument::new().map_err(|e| format!("XmlDocument::new: {e}"))?;
    doc.LoadXml(&HSTRING::from(&xml))
        .map_err(|e| format!("XmlDocument::LoadXml: {e}"))?;
    let toast = ToastNotification::CreateToastNotification(&doc)
        .map_err(|e| format!("CreateToastNotification: {e}"))?;
    if let Some(tag) = opts.replace_tag.as_deref() {
        let _ = toast.SetTag(&HSTRING::from(windows_toast_tag(tag)));
        let _ = toast.SetGroup(&HSTRING::from(WINDOWS_TOAST_GROUP));
    }
    let space_url = opts.space_url.clone();
    let msg_id = opts.msg_id;
    let handler = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
        if let Some(tx) = OS_CMD_TX.get() {
            if let Some((is_dm, target_id)) = target.clone() {
                let _ = tx.send(OsCommand::OpenNotifTarget {
                    is_dm,
                    target_id,
                    space_url: space_url.clone(),
                    msg_id,
                });
            } else {
                let _ = tx.send(OsCommand::Focus);
            }
        }
        Ok(())
    });
    let _ = toast.Activated(&handler);
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(WINDOWS_AUMID))
        .map_err(|e| format!("CreateToastNotifierWithId: {e}"))?;
    notifier
        .Show(&toast)
        .map_err(|e| format!("ToastNotifier::Show: {e}"))?;
    if let Some(tag) = opts.replace_tag.as_deref() {
        active.retain(|(t, _)| t.as_deref() != Some(tag));
    }
    while active.len() >= ACTIVE_WIN_TOASTS_MAX {
        active.pop_front();
    }
    active.push_back((opts.replace_tag.clone(), toast));
    Ok(())
}

pub(super) fn show_windows_toast(
    title: &str,
    body: &str,
    target: Option<(bool, String)>,
    opts: &DesktopNotifyOpts,
) -> Result<(), String> {
    let (ack_tx, ack_rx) = std::sync::mpsc::sync_channel(1);
    windows_toast_sender()
        .send(WinToastCmd::Show {
            title: title.to_string(),
            body: body.to_string(),
            target,
            opts: opts.clone(),
            ack: Some(ack_tx),
        })
        .map_err(|_| "windows toast worker unavailable".to_string())?;
    ack_rx
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "windows toast worker timed out".to_string())?
}

fn dismiss_windows_tag_on_mta(tag: &str) {
    use windows::UI::Notifications::ToastNotificationManager;
    use windows_core::HSTRING;

    if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupedTagWithId(
            &HSTRING::from(windows_toast_tag(tag)),
            &HSTRING::from(WINDOWS_TOAST_GROUP),
            &HSTRING::from(WINDOWS_AUMID),
        );
    }
}
