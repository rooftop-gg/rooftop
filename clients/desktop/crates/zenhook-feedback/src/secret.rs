//! What lets the author, and nobody else, read the answers: 32 random bytes in hex, in a file only
//! they can open. The file exists once something was sent, so an app nobody wrote from calls nobody.

use crate::random_hex;
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::Path;

const FILE: &str = "zenhook-feedback";

pub(crate) fn read(folder: &Path) -> Option<String> {
    let path = folder.join(FILE);
    // A link would let another program choose the file.
    if !fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let secret = fs::read_to_string(&path).ok()?;
    let good = secret.len() == 64 && secret.bytes().all(|b| b.is_ascii_hexdigit());
    good.then(|| {
        // It may come back from a backup, open to all.
        let _ = only_owner(&path);
        secret
    })
}

/// The kept secret, or a new one. When it cannot be written, answers last as long as the app runs.
pub(crate) fn read_or_make(folder: &Path) -> String {
    if let Some(secret) = read(folder) {
        return secret;
    }
    let secret = random_hex(32);
    match write(folder, &secret) {
        Ok(()) => secret,
        // The app runs twice, and the other one was first.
        Err(e) if e.kind() == ErrorKind::AlreadyExists => read(folder).unwrap_or(secret),
        Err(_) => secret,
    }
}

/// Written aside, closed to others, then given its name in one step that fails if it is taken.
fn write(folder: &Path, secret: &str) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let path = folder.join(FILE);
    let aside = folder.join(format!("{FILE}.{}", random_hex(4)));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&aside)?;
    let done = only_owner(&aside)
        .and_then(|()| file.write_all(secret.as_bytes()))
        .and_then(|()| file.sync_all())
        .and_then(|()| {
            if read(folder).is_none() {
                // Damaged, or not a file: it opens nothing any more.
                match fs::remove_file(&path) {
                    Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
            }
            fs::hard_link(&aside, &path)
        });
    drop(file);
    let _ = fs::remove_file(&aside);
    done
}

#[cfg(unix)]
fn only_owner(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

/// Replaces what the folder hands down by one line: this user, everything.
#[cfg(windows)]
fn only_owner(path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree};
    use windows_sys::Win32::Security::Authorization::{
        EXPLICIT_ACCESS_W, NO_MULTIPLE_TRUSTEE, SE_FILE_OBJECT, SET_ACCESS, SetEntriesInAclW,
        SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_USER, TRUSTEE_W,
    };
    use windows_sys::Win32::Security::{
        ACL, DACL_SECURITY_INFORMATION, GetTokenInformation, NO_INHERITANCE,
        PROTECTED_DACL_SECURITY_INFORMATION, TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    const FILE_ALL_ACCESS: u32 = 0x001F_01FF;

    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // A TOKEN_USER and the SID it points to, 68 bytes at most, aligned for a pointer.
    let mut user = [0u64; 32];
    let mut token = null_mut();
    let mut size = 0;
    // SAFETY: every pointer is to a live local of the type asked for, `user` outlives the calls
    // that read the SID inside it, and the token and the list are released once.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let known = GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast(),
            size_of_val(&user) as u32,
            &mut size,
        );
        let error = io::Error::last_os_error();
        CloseHandle(token);
        if known == 0 {
            return Err(error);
        }
        let access = EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: SET_ACCESS,
            grfInheritance: NO_INHERITANCE,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_USER,
                ptstrName: (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid.cast(),
            },
        };
        let mut list: *mut ACL = null_mut();
        let code = SetEntriesInAclW(1, &access, null(), &mut list);
        if code != 0 {
            return Err(io::Error::from_raw_os_error(code as i32));
        }
        let code = SetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            list,
            null(),
        );
        LocalFree(list.cast());
        if code != 0 {
            return Err(io::Error::from_raw_os_error(code as i32));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("zf-{}", random_hex(8)))
    }

    #[test]
    fn made_once_then_read() {
        let folder = folder();
        assert_eq!(read(&folder), None);
        let secret = read_or_make(&folder);
        assert_eq!(secret.len(), 64);
        assert_eq!(read_or_make(&folder), secret);
        assert_eq!(
            fs::read_dir(&folder).unwrap().count(),
            1,
            "nothing left aside"
        );
        fs::write(folder.join(FILE), "damaged").unwrap();
        let again = read_or_make(&folder);
        assert_ne!(again, secret);
        assert_eq!(read(&folder), Some(again));
        fs::remove_dir_all(folder).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_opens_it() {
        use std::os::unix::fs::PermissionsExt;
        let folder = folder();
        read_or_make(&folder);
        let path = folder.join(FILE);
        let mode = || fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(), 0o600);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        read(&folder).unwrap();
        assert_eq!(mode(), 0o600);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_folder_that_cannot_be_written_still_gives_a_secret() {
        let file = std::env::temp_dir().join(format!("zf-{}", random_hex(8)));
        fs::write(&file, "").unwrap();
        assert_eq!(read_or_make(&file).len(), 64);
        fs::remove_file(file).unwrap();
    }
}
