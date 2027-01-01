use anyhow::{Context, Result, anyhow};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use parking_lot::Mutex;
use serde::Deserialize;
use sha2::{Digest, Sha512};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::LazyLock,
    time::{Duration, Instant},
};

#[derive(Debug, Clone)]
struct VerifiedArtifact {
    version: String,
    sha512: String,
}

/// Process-private registry of artifacts verified by `download_and_verify_in`, preventing disk TOCTOU
/// tampering or rollback between download completion and post-quit installation.
static VERIFIED_ARTIFACTS: LazyLock<Mutex<HashMap<PathBuf, VerifiedArtifact>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn canonical_artifact_key(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn record_verified_artifact(path: &Path, version: &str, sha512: &str) {
    let key = canonical_artifact_key(path);
    VERIFIED_ARTIFACTS.lock().insert(
        key,
        VerifiedArtifact {
            version: version.to_string(),
            sha512: sha512.to_string(),
        },
    );
}

/// What a message says of a file. Its whole path holds the name of the user, and messages go in reports.
fn name_of(path: &Path) -> std::borrow::Cow<'_, str> {
    path.file_name().unwrap_or_default().to_string_lossy()
}

fn verify_staged_artifact_before_launch(artifact_path: &Path, current_version: &str) -> Result<VerifiedArtifact> {
    if parse_semver(current_version) == (0, 0, 0) {
        return Err(anyhow!(
            "refused update install with invalid running version: {current_version:?}"
        ));
    }
    if !artifact_path.exists() {
        return Err(anyhow!(
            "Fichier de mise à jour introuvable : {}",
            name_of(artifact_path)
        ));
    }
    let key = canonical_artifact_key(artifact_path);
    let expected = VERIFIED_ARTIFACTS
        .lock()
        .get(&key)
        .cloned()
        .ok_or_else(|| anyhow!("refused unverified update artifact: {}", name_of(artifact_path)))?;
    if parse_semver(&expected.version) <= parse_semver(current_version) {
        return Err(anyhow!(
            "refused update downgrade or same-version install ({} <= {current_version})",
            expected.version
        ));
    }
    verify_sha512_base64(artifact_path, &expected.sha512)
        .context("pre-launch SHA-512 verification failed (possible TOCTOU tampering)")?;
    Ok(expected)
}

/// Copy a verified regular file (rejecting symlinks) to `dest` in a single read pass while
/// verifying its SHA-512 digest against `expected_sha512_b64`, deleting `dest` on any mismatch.
#[cfg(any(target_os = "linux", test))]
fn copy_verified_regular_file(
    src: &Path,
    expected_sha512_b64: &str,
    dest: &Path,
) -> Result<()> {
    use std::io::{Read, Write};
    let meta = std::fs::symlink_metadata(src).context("stat update artifact")?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(anyhow!("refused non-regular or symlink update artifact: {}", name_of(src)));
    }
    let mut reader = std::fs::File::open(src).context("open update artifact")?;
    let mut writer = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(dest)
        .context("create staged update file")?;
    let mut hasher = Sha512::new();
    let mut buf = [0u8; 64 * 1024];
    let res: Result<()> = (|| {
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            writer.write_all(&buf[..n])?;
        }
        writer.flush()?;
        let actual = B64.encode(hasher.finalize());
        if actual != expected_sha512_b64.trim() {
            return Err(anyhow!(
                "update artifact SHA-512 mismatch during staging copy (possible TOCTOU tampering)"
            ));
        }
        Ok(())
    })();
    if let Err(err) = res {
        drop(writer);
        let _ = std::fs::remove_file(dest);
        return Err(err);
    }
    Ok(())
}

/// Inspect a macOS `.zip` update archive in memory while verifying its SHA-512 digest in a single pass.
/// Rejects symlinks (`S_IFLNK = 0o120000`), special files/devices/FIFOs, path traversal (`..`),
/// absolute/Windows paths, entries outside `Rooftop.app/`, and Central-Directory vs Local-Header
/// filename mismatches BEFORE `ditto` ever touches the filesystem.
#[cfg(any(target_os = "macos", test))]
fn verify_macos_zip_safe(zip_path: &Path, expected_sha512_b64: &str) -> Result<Vec<u8>> {
    const MAX_ZIP_BYTES: u64 = 512 * 1024 * 1024;
    let meta = std::fs::symlink_metadata(zip_path).context("stat macOS update zip")?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(anyhow!("refused symlink or non-regular macOS update zip"));
    }
    if meta.len() == 0 || meta.len() > MAX_ZIP_BYTES {
        return Err(anyhow!("macOS update zip size out of bounds ({} bytes)", meta.len()));
    }
    let bytes = std::fs::read(zip_path).context("read macOS update zip")?;
    if B64.encode(Sha512::digest(&bytes)) != expected_sha512_b64.trim() {
        return Err(anyhow!(
            "macOS update zip SHA-512 mismatch before inspection (possible TOCTOU tampering)"
        ));
    }
    if bytes.len() < 22 {
        return Err(anyhow!("truncated macOS update zip"));
    }

    let le16 = |off: usize| -> Result<u16> {
        let s = bytes.get(off..off + 2).ok_or_else(|| anyhow!("zip read out of bounds"))?;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    };
    let le32 = |off: usize| -> Result<u32> {
        let s = bytes.get(off..off + 4).ok_or_else(|| anyhow!("zip read out of bounds"))?;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    };

    // Locate End of Central Directory record (signature 0x06054b50) within the trailing 64 KiB + 22 bytes.
    let search_start = bytes.len().saturating_sub(65_557);
    let mut eocd_off = None;
    for pos in (search_start..=bytes.len() - 22).rev() {
        if bytes[pos..pos + 4] == [0x50, 0x4b, 0x05, 0x06] {
            let comment_len = le16(pos + 20)? as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_off = Some(pos);
                break;
            }
        }
    }
    let eocd = eocd_off.ok_or_else(|| anyhow!("missing ZIP EOCD record"))?;
    let disk_no = le16(eocd + 4)?;
    let cd_disk = le16(eocd + 6)?;
    let entries_disk = le16(eocd + 8)?;
    let entries_total = le16(eocd + 10)?;
    let cd_size = le32(eocd + 12)? as usize;
    let cd_offset = le32(eocd + 16)? as usize;
    if disk_no != 0 || cd_disk != 0 || entries_disk != entries_total || entries_total == 0 {
        return Err(anyhow!("unsupported multi-disk or empty macOS update zip"));
    }
    if entries_total == u16::MAX || cd_size == u32::MAX as usize || cd_offset == u32::MAX as usize {
        return Err(anyhow!("unsupported ZIP64 macOS update archive"));
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| anyhow!("ZIP central directory overflow"))?;
    if cd_end > eocd {
        return Err(anyhow!("ZIP central directory exceeds archive bounds"));
    }

    let mut pos = cd_offset;
    let mut saw_app_entry = false;
    let mut expected_lfh_off: usize = 0;
    for _ in 0..entries_total {
        if pos + 46 > cd_end || bytes[pos..pos + 4] != [0x50, 0x4b, 0x01, 0x02] {
            return Err(anyhow!("invalid ZIP central directory entry header"));
        }
        let version_made_by = le16(pos + 4)?;
        let flags = le16(pos + 8)?;
        let comp_size = le32(pos + 20)? as usize;
        let name_len = le16(pos + 28)? as usize;
        let extra_len = le16(pos + 30)? as usize;
        let comment_len = le16(pos + 32)? as usize;
        let ext_attr = le32(pos + 38)?;
        let local_off = le32(pos + 42)? as usize;

        let name_end = pos + 46 + name_len;
        let next_pos = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or_else(|| anyhow!("ZIP entry header overflow"))?;
        if next_pos > cd_end {
            return Err(anyhow!("ZIP entry header out of central directory bounds"));
        }

        let name_bytes = &bytes[pos + 46..name_end];
        if name_bytes.contains(&0) {
            return Err(anyhow!("ZIP entry contains NUL byte"));
        }
        let name = std::str::from_utf8(name_bytes).context("non-UTF8 ZIP entry name")?;
        if name.is_empty() || name.starts_with('/') || name.starts_with('\\') || name.contains('\\') {
            return Err(anyhow!("refused unsafe macOS ZIP path: {name}"));
        }
        for comp in std::path::Path::new(name).components() {
            match comp {
                std::path::Component::ParentDir
                | std::path::Component::RootDir
                | std::path::Component::Prefix(_) => {
                    return Err(anyhow!("refused macOS ZIP traversal path: {name}"));
                }
                _ => {}
            }
        }
        if name != "Rooftop.app" && name != "Rooftop.app/" && !name.starts_with("Rooftop.app/") {
            return Err(anyhow!("refused macOS ZIP entry outside Rooftop.app/: {name}"));
        }
        saw_app_entry = true;

        // Inspect Unix mode bits in upper 16 bits of external attributes:
        // reject symlinks (0o120000), FIFOs, devices, sockets, and any unknown non-reg/non-dir type.
        let unix_mode = (ext_attr >> 16) as u16;
        let file_type = unix_mode & 0o170000;
        let host_os = version_made_by >> 8;
        match file_type {
            0o100000 | 0o040000 => {}
            0 if host_os == 0 => {}
            _ => {
                return Err(anyhow!(
                    "refused unsafe macOS ZIP entry type 0o{file_type:o} (symlink/special) for {name}"
                ));
            }
        }

        // Cross-check contiguous Local File Header layout & exact filename to block both
        // CD/LFH filename mismatches and hidden unreferenced Local File Headers (ZIP polyglots).
        if local_off != expected_lfh_off {
            return Err(anyhow!(
                "ZIP local header offset mismatch for {name} (expected {expected_lfh_off}, got {local_off})"
            ));
        }
        if local_off + 30 > cd_offset || bytes[local_off..local_off + 4] != [0x50, 0x4b, 0x03, 0x04] {
            return Err(anyhow!("invalid ZIP local file header for {name}"));
        }
        let lfh_flags = le16(local_off + 6)?;
        if (lfh_flags & 0x08) != (flags & 0x08) {
            return Err(anyhow!("ZIP data-descriptor flag mismatch for {name}"));
        }
        let lfh_name_len = le16(local_off + 26)? as usize;
        let lfh_extra_len = le16(local_off + 28)? as usize;
        let lfh_name_end = local_off + 30 + lfh_name_len;
        if lfh_name_end > cd_offset || &bytes[local_off + 30..lfh_name_end] != name_bytes {
            return Err(anyhow!("ZIP local header filename mismatch for {name}"));
        }
        let after_data = lfh_name_end
            .checked_add(lfh_extra_len)
            .and_then(|v| v.checked_add(comp_size))
            .ok_or_else(|| anyhow!("ZIP local entry size overflow"))?;
        if after_data > cd_offset {
            return Err(anyhow!("ZIP local entry payload exceeds central directory offset"));
        }
        expected_lfh_off = if (flags & 0x08) != 0 {
            let has_sig = bytes
                .get(after_data..after_data + 4)
                .map(|s| s == [0x50, 0x4b, 0x07, 0x08])
                .unwrap_or(false);
            let dd_len = if has_sig { 16 } else { 12 };
            after_data
                .checked_add(dd_len)
                .ok_or_else(|| anyhow!("ZIP data descriptor overflow"))?
        } else {
            after_data
        };
        if expected_lfh_off > cd_offset {
            return Err(anyhow!("ZIP data descriptor exceeds central directory offset"));
        }

        pos = next_pos;
    }
    if pos != cd_end || cd_end != eocd || expected_lfh_off != cd_offset || !saw_app_entry {
        return Err(anyhow!("incomplete or non-contiguous macOS update ZIP archive"));
    }
    Ok(bytes)
}

/// Safely extract the single expected `rooftop-native` regular file from a `.tar.gz` update archive
/// in-process while verifying the exact compressed stream's SHA-512 digest in a single pass.
/// Eliminates external `tar` CLI parsing ambiguities, path traversal, symlinks/hardlinks, gzip bombs,
/// and verify-then-extract TOCTOU races.
#[cfg(any(target_os = "linux", test))]
fn extract_single_binary_from_targz(
    artifact_path: &Path,
    expected_sha512_b64: &str,
    dest_path: &Path,
) -> Result<()> {
    use std::io::{Read, Write};

    const MAX_EXTRACTED_BYTES: u64 = 256 * 1024 * 1024;

    struct HashingReader<R> {
        inner: R,
        hasher: Sha512,
    }

    impl<R: Read> Read for HashingReader<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.inner.read(buf)?;
            if n > 0 {
                self.hasher.update(&buf[..n]);
            }
            Ok(n)
        }
    }

    fn parse_tar_octal(field: &[u8]) -> Result<u64> {
        let trimmed = field
            .iter()
            .copied()
            .take_while(|&b| b != 0)
            .collect::<Vec<u8>>();
        let s = std::str::from_utf8(&trimmed)
            .context("non-UTF8 tar header number")?
            .trim();
        if s.is_empty() {
            return Ok(0);
        }
        u64::from_str_radix(s, 8).with_context(|| format!("invalid tar octal field: {s:?}"))
    }

    fn parse_tar_cstr(field: &[u8]) -> Result<&str> {
        let end = field.iter().position(|&b| b == 0).unwrap_or(field.len());
        std::str::from_utf8(&field[..end]).context("non-UTF8 tar entry name")
    }

    fn verify_tar_checksum(hdr: &[u8; 512]) -> Result<()> {
        let recorded = parse_tar_octal(&hdr[148..156])?;
        let mut unsigned_sum: u64 = 0;
        let mut signed_sum: i64 = 0;
        for (i, &b) in hdr.iter().enumerate() {
            let v = if (148..156).contains(&i) { b' ' } else { b };
            unsigned_sum += v as u64;
            signed_sum += (v as i8) as i64;
        }
        if recorded != unsigned_sum && recorded != signed_sum as u64 {
            return Err(anyhow!("corrupt tar header checksum"));
        }
        Ok(())
    }

    let file = std::fs::File::open(artifact_path).context("open update tar.gz")?;
    let mut decoder = flate2::read::GzDecoder::new(HashingReader {
        inner: std::io::BufReader::new(file),
        hasher: Sha512::new(),
    });

    let mut total_uncompressed: u64 = 0;
    let mut extracted_binary = false;
    let mut hdr = [0u8; 512];
    let mut zero_blocks = 0u8;

    let extract_res: Result<()> = (|| {
        loop {
            let mut filled = 0usize;
            while filled < 512 {
                let n = decoder.read(&mut hdr[filled..])?;
                if n == 0 {
                    if filled == 0 {
                        break;
                    }
                    return Err(anyhow!("truncated tar header in update archive"));
                }
                filled += n;
            }
            if filled == 0 {
                break;
            }
            total_uncompressed = total_uncompressed.saturating_add(512);
            if total_uncompressed > MAX_EXTRACTED_BYTES {
                return Err(anyhow!("update archive exceeds maximum uncompressed size"));
            }
            if hdr.iter().all(|&b| b == 0) {
                zero_blocks += 1;
                if zero_blocks >= 2 {
                    break;
                }
                continue;
            }
            zero_blocks = 0;
            verify_tar_checksum(&hdr)?;

            let name_raw = parse_tar_cstr(&hdr[0..100])?;
            let prefix_raw = parse_tar_cstr(&hdr[345..500])?;
            let full_name = if prefix_raw.is_empty() {
                name_raw.to_string()
            } else {
                format!("{prefix_raw}/{name_raw}")
            };
            let typeflag = hdr[156];
            let size = parse_tar_octal(&hdr[124..136])?;
            if size > MAX_EXTRACTED_BYTES || total_uncompressed.saturating_add(size) > MAX_EXTRACTED_BYTES {
                return Err(anyhow!("update archive entry exceeds maximum size"));
            }
            let padded = size.div_ceil(512) * 512;
            total_uncompressed = total_uncompressed.saturating_add(padded);
            if total_uncompressed > MAX_EXTRACTED_BYTES {
                return Err(anyhow!("update archive exceeds maximum uncompressed size"));
            }

            // Reject any absolute path, traversal, Windows separator, or unexpected link/device entry.
            if full_name.starts_with('/') || full_name.starts_with('\\') || full_name.contains('\\') {
                return Err(anyhow!("refused unsafe tar path: {full_name}"));
            }
            let trimmed = full_name.strip_prefix("./").unwrap_or(&full_name);
            let normalized = trimmed.trim_end_matches('/');
            for comp in std::path::Path::new(&full_name).components() {
                match comp {
                    std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_) => {
                        return Err(anyhow!("refused tar path traversal: {full_name}"));
                    }
                    _ => {}
                }
            }

            match typeflag {
                b'5' => {
                    if !normalized.is_empty() && normalized != "." && normalized != "licenses" {
                        return Err(anyhow!("refused unexpected directory in update archive: {full_name}"));
                    }
                    if size != 0 {
                        return Err(anyhow!("refused non-empty directory entry in update archive"));
                    }
                }
                b'0' | 0 => {
                    // Safely skip bundled license notices shipped by dist-linux.sh under `licenses/<file>`
                    // without writing them to disk; only single-segment basenames are allowed.
                    if let Some(lic_name) = normalized.strip_prefix("licenses/") {
                        if lic_name.is_empty()
                            || lic_name.contains('/')
                            || lic_name.contains('\\')
                            || lic_name == "."
                            || lic_name == ".."
                        {
                            return Err(anyhow!("refused unsafe license path in update archive: {full_name}"));
                        }
                        let mut remaining = padded;
                        let mut skip = [0u8; 8192];
                        while remaining > 0 {
                            let want = remaining.min(skip.len() as u64) as usize;
                            let n = decoder.read(&mut skip[..want])?;
                            if n == 0 {
                                return Err(anyhow!("truncated tar license payload"));
                            }
                            remaining -= n as u64;
                        }
                        continue;
                    }
                    if normalized != "rooftop-native" {
                        return Err(anyhow!("refused unexpected file in update archive: {full_name}"));
                    }
                    if extracted_binary {
                        return Err(anyhow!("refused duplicate rooftop-native entry in update archive"));
                    }
                    let mut out = std::fs::OpenOptions::new()
                        .write(true)
                        .create(true)
                        .truncate(true)
                        .open(dest_path)
                        .context("create staged binary")?;
                    let mut remaining = size;
                    let mut buf = [0u8; 32 * 1024];
                    while remaining > 0 {
                        let want = remaining.min(buf.len() as u64) as usize;
                        let n = decoder.read(&mut buf[..want])?;
                        if n == 0 {
                            return Err(anyhow!("truncated tar entry payload"));
                        }
                        out.write_all(&buf[..n])?;
                        remaining -= n as u64;
                    }
                    out.flush()?;
                    let pad = (padded - size) as usize;
                    if pad > 0 {
                        let mut skip = [0u8; 512];
                        decoder.read_exact(&mut skip[..pad])?;
                    }
                    extracted_binary = true;
                }
                _ => {
                    return Err(anyhow!(
                        "refused unsafe tar entry type 0x{typeflag:02x} for {full_name}"
                    ));
                }
            }
        }

        if !extracted_binary {
            return Err(anyhow!("update archive missing rooftop-native binary"));
        }
        // Drain any remaining compressed bytes so the SHA-512 covers the entire file on disk.
        let mut tail = [0u8; 8192];
        loop {
            let n = decoder.read(&mut tail)?;
            if n == 0 {
                break;
            }
            total_uncompressed = total_uncompressed.saturating_add(n as u64);
            if total_uncompressed > MAX_EXTRACTED_BYTES {
                return Err(anyhow!("update archive trailing stream exceeds maximum size"));
            }
        }
        let mut hashing = decoder.into_inner();
        while hashing.read(&mut tail)? > 0 {}
        let actual_b64 = B64.encode(hashing.hasher.finalize());
        if actual_b64 != expected_sha512_b64.trim() {
            return Err(anyhow!(
                "update archive SHA-512 mismatch during extraction (possible TOCTOU tampering)"
            ));
        }
        Ok(())
    })();

    if let Err(err) = extract_res {
        let _ = std::fs::remove_file(dest_path);
        return Err(err);
    }
    Ok(())
}

/// Verify the Authenticode signature, pinned publisher identity, and signed PE `FileVersion`
/// of a Windows update installer via `WinVerifyTrust`, `crypt32`, and `version.dll` using an
/// already-locked `FILE_SHARE_READ`-only handle so the file cannot be swapped between checks.
#[cfg(target_os = "windows")]
fn verify_windows_authenticode(
    artifact_path: &Path,
    locked_file: &std::fs::File,
    current_version: &str,
) -> Result<()> {
    #[cfg(debug_assertions)]
    if std::env::var("ROOFTOP_ALLOW_UNSIGNED_UPDATE").ok().as_deref() == Some("1") {
        return Ok(());
    }
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct WinTrustFileInfo {
        cb_struct: u32,
        pcwsz_file_path: *const u16,
        h_file: *mut c_void,
        pg_known_subject: *const Guid,
    }

    #[repr(C)]
    struct WinTrustData {
        cb_struct: u32,
        p_policy_callback_data: *mut c_void,
        p_sip_client_data: *mut c_void,
        dw_ui_choice: u32,
        fdw_revocation_checks: u32,
        dw_union_choice: u32,
        p_file: *mut WinTrustFileInfo,
        dw_state_action: u32,
        h_wvt_state_data: *mut c_void,
        pwsz_url_reference: *const u16,
        dw_prov_flags: u32,
        dw_ui_context: u32,
        p_signature_settings: *mut c_void,
    }

    #[repr(C)]
    struct CryptProviderCert {
        cb_struct: u32,
        p_cert: *const c_void,
    }

    #[repr(C)]
    struct VsFixedFileInfo {
        dw_signature: u32,
        dw_struc_version: u32,
        dw_file_version_ms: u32,
        dw_file_version_ls: u32,
        dw_product_version_ms: u32,
        dw_product_version_ls: u32,
        dw_file_flags_mask: u32,
        dw_file_flags: u32,
        dw_file_os: u32,
        dw_file_type: u32,
        dw_file_subtype: u32,
        dw_file_date_ms: u32,
        dw_file_date_ls: u32,
    }

    #[link(name = "wintrust")]
    unsafe extern "system" {
        fn WinVerifyTrust(
            hwnd: *mut c_void,
            pg_action_id: *mut Guid,
            p_wvt_data: *mut c_void,
        ) -> i32;
        fn WTHelperProvDataFromStateData(h_state_data: *mut c_void) -> *mut c_void;
        fn WTHelperGetProvSignerFromChain(
            p_prov_data: *mut c_void,
            idx_signer: u32,
            f_counter_signer: i32,
            idx_counter_signer: u32,
        ) -> *mut c_void;
        fn WTHelperGetProvCertFromChain(
            p_sgnr: *mut c_void,
            idx_cert: u32,
        ) -> *const CryptProviderCert;
    }

    #[link(name = "crypt32")]
    unsafe extern "system" {
        fn CertGetNameStringW(
            p_cert_context: *const c_void,
            dw_type: u32,
            dw_flags: u32,
            pv_type_para: *const c_void,
            psz_name_string: *mut u16,
            cch_name_string: u32,
        ) -> u32;
    }

    #[link(name = "version")]
    unsafe extern "system" {
        fn GetFileVersionInfoSizeW(lptstr_filename: *const u16, lpdw_handle: *mut u32) -> u32;
        fn GetFileVersionInfoW(
            lptstr_filename: *const u16,
            dw_handle: u32,
            dw_len: u32,
            lp_data: *mut c_void,
        ) -> i32;
        fn VerQueryValueW(
            p_block: *const c_void,
            lp_sub_block: *const u16,
            lplp_buffer: *mut *mut c_void,
            pu_len: *mut u32,
        ) -> i32;
    }

    const WTD_UI_NONE: u32 = 2;
    const WTD_REVOKE_WHOLECHAIN: u32 = 1;
    const WTD_CHOICE_FILE: u32 = 1;
    const WTD_STATEACTION_VERIFY: u32 = 1;
    const WTD_STATEACTION_CLOSE: u32 = 2;
    const WTD_SAFER_FLAG: u32 = 0x0000_0100;
    const INVALID_HANDLE_VALUE: *mut c_void = (-1isize) as *mut c_void;
    const CERT_NAME_ATTR_TYPE: u32 = 3;
    const CERT_NAME_SIMPLE_DISPLAY_TYPE: u32 = 4;

    fn read_cert_name(cert: *const c_void, dw_type: u32, oid: Option<&[u8]>) -> Option<String> {
        let oid_ptr = oid
            .map(|b| b.as_ptr().cast::<c_void>())
            .unwrap_or(std::ptr::null());
        // SAFETY: `cert` is a valid PCCERT_CONTEXT held alive until WTD_STATEACTION_CLOSE.
        let needed = unsafe { CertGetNameStringW(cert, dw_type, 0, oid_ptr, std::ptr::null_mut(), 0) };
        if needed <= 1 {
            return None;
        }
        let mut buf = vec![0u16; needed as usize];
        let written = unsafe { CertGetNameStringW(cert, dw_type, 0, oid_ptr, buf.as_mut_ptr(), needed) };
        if written <= 1 {
            return None;
        }
        let end = (written as usize).saturating_sub(1).min(buf.len());
        let s = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    }

    fn verify_and_extract_signer(path: &Path, h_file: *mut c_void) -> Result<(String, Option<String>)> {
        let mut action_guid = Guid {
            data1: 0x00aa_c56b,
            data2: 0xcd44,
            data3: 0x11d0,
            data4: [0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0x95, 0xee],
        };
        let wide_path: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut file_info = WinTrustFileInfo {
            cb_struct: std::mem::size_of::<WinTrustFileInfo>() as u32,
            pcwsz_file_path: wide_path.as_ptr(),
            h_file,
            pg_known_subject: std::ptr::null(),
        };
        let mut data = WinTrustData {
            cb_struct: std::mem::size_of::<WinTrustData>() as u32,
            p_policy_callback_data: std::ptr::null_mut(),
            p_sip_client_data: std::ptr::null_mut(),
            dw_ui_choice: WTD_UI_NONE,
            fdw_revocation_checks: WTD_REVOKE_WHOLECHAIN,
            dw_union_choice: WTD_CHOICE_FILE,
            p_file: &mut file_info,
            dw_state_action: WTD_STATEACTION_VERIFY,
            h_wvt_state_data: std::ptr::null_mut(),
            pwsz_url_reference: std::ptr::null(),
            dw_prov_flags: WTD_SAFER_FLAG,
            dw_ui_context: 0,
            p_signature_settings: std::ptr::null_mut(),
        };
        // SAFETY: All pointers reference stack-pinned structs valid across VERIFY -> inspect -> CLOSE.
        let (status, signer_info) = unsafe {
            let res = WinVerifyTrust(
                INVALID_HANDLE_VALUE,
                &mut action_guid,
                (&mut data as *mut WinTrustData).cast::<c_void>(),
            );
            let extracted = if res == 0 && !data.h_wvt_state_data.is_null() {
                let prov = WTHelperProvDataFromStateData(data.h_wvt_state_data);
                let sgnr = if !prov.is_null() {
                    WTHelperGetProvSignerFromChain(prov, 0, 0, 0)
                } else {
                    std::ptr::null_mut()
                };
                let cert_entry = if !sgnr.is_null() {
                    WTHelperGetProvCertFromChain(sgnr, 0)
                } else {
                    std::ptr::null()
                };
                if !cert_entry.is_null()
                    && ((*cert_entry).cb_struct as usize) >= std::mem::size_of::<CryptProviderCert>()
                    && !(*cert_entry).p_cert.is_null()
                {
                    let p_cert = (*cert_entry).p_cert;
                    let cn = read_cert_name(p_cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, None);
                    let org = read_cert_name(p_cert, CERT_NAME_ATTR_TYPE, Some(b"2.5.4.10\0"));
                    cn.map(|c| (c, org))
                } else {
                    None
                }
            } else {
                None
            };
            data.dw_state_action = WTD_STATEACTION_CLOSE;
            let _ = WinVerifyTrust(
                INVALID_HANDLE_VALUE,
                &mut action_guid,
                (&mut data as *mut WinTrustData).cast::<c_void>(),
            );
            (res, extracted)
        };
        if status != 0 {
            return Err(anyhow!(
                "Windows Authenticode signature verification failed (status=0x{:08x}) for {}",
                status as u32,
                name_of(path)
            ));
        }
        signer_info.ok_or_else(|| anyhow!("unable to read Authenticode leaf certificate subject"))
    }

    fn read_pe_file_version(path: &Path) -> Result<(u32, u32, u32)> {
        let wide_path: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut handle: u32 = 0;
        // SAFETY: `wide_path` is NUL-terminated UTF-16; `buf` is allocated to exact size returned.
        unsafe {
            let size = GetFileVersionInfoSizeW(wide_path.as_ptr(), &mut handle);
            if size == 0 {
                return Err(anyhow!("Windows installer missing PE version resource"));
            }
            let mut buf = vec![0u8; size as usize];
            if GetFileVersionInfoW(wide_path.as_ptr(), 0, size, buf.as_mut_ptr().cast::<c_void>()) == 0 {
                return Err(anyhow!("GetFileVersionInfoW failed for {}", name_of(path)));
            }
            let sub_block: [u16; 2] = [b'\\' as u16, 0];
            let mut info_ptr: *mut c_void = std::ptr::null_mut();
            let mut info_len: u32 = 0;
            if VerQueryValueW(
                buf.as_ptr().cast::<c_void>(),
                sub_block.as_ptr(),
                &mut info_ptr,
                &mut info_len,
            ) == 0
                || info_ptr.is_null()
                || (info_len as usize) < std::mem::size_of::<VsFixedFileInfo>()
            {
                return Err(anyhow!("VerQueryValueW failed to read VS_FIXEDFILEINFO"));
            }
            let info = &*(info_ptr.cast::<VsFixedFileInfo>());
            if info.dw_signature != 0xfeef_04bd {
                return Err(anyhow!("invalid VS_FIXEDFILEINFO signature"));
            }
            let major = (info.dw_file_version_ms >> 16) & 0xffff;
            let minor = info.dw_file_version_ms & 0xffff;
            let patch = (info.dw_file_version_ls >> 16) & 0xffff;
            Ok((major, minor, patch))
        }
    }

    let (art_cn, art_org) = verify_and_extract_signer(artifact_path, locked_file.as_raw_handle())?;
    let art_identity = art_org.as_deref().unwrap_or(&art_cn).trim().to_ascii_lowercase();

    // Pin signer identity to the running executable's verified Authenticode signer (supports official
    // Solar Beam builds AND self-signed forks without hardcoding one thumbprint across cert renewals).
    // When the running exe is unsigned (local dev build), fall back to the exact compiled publisher pin.
    let expected_publisher = std::env::current_exe()
        .ok()
        .and_then(|exe| verify_and_extract_signer(&exe, std::ptr::null_mut()).ok())
        .map(|(cn, org)| org.unwrap_or(cn).trim().to_ascii_lowercase())
        .unwrap_or_else(|| {
            option_env!("ROOFTOP_WINDOWS_PUBLISHER")
                .unwrap_or("Solar Beam SAS")
                .trim()
                .to_ascii_lowercase()
        });

    let art_cn_low = art_cn.trim().to_ascii_lowercase();
    let signer_matches = !expected_publisher.is_empty()
        && (art_identity == expected_publisher || art_cn_low == expected_publisher);
    if !signer_matches {
        return Err(anyhow!(
            "refused Windows update signed by unexpected publisher ({art_cn} / {:?}, expected {expected_publisher})",
            art_org
        ));
    }

    // Anti-rollback: verify the Authenticode-signed PE FileVersion is strictly newer than current_version.
    let pe_ver = read_pe_file_version(artifact_path)?;
    if pe_ver <= parse_semver(current_version) {
        return Err(anyhow!(
            "refused Windows update downgrade or same-version PE ({}.{}.{} <= {current_version})",
            pe_ver.0,
            pe_ver.1,
            pe_ver.2
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateManifest {
    pub version: String,
    pub major: u32,
    pub url: String,
    pub sha512: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum UpdateStatus {
    #[default]
    Idle,
    Checking,
    /// Found a newer release while in a voice call; downloads automatically once the call ends.
    Deferred {
        manifest: UpdateManifest,
    },
    Downloading {
        version: String,
        percent: u8,
    },
    Ready {
        version: String,
        artifact_path: PathBuf,
    },
    Installing {
        version: String,
    },
    Current(String),
    Failed(String),
}

impl UpdateStatus {
    pub fn short_label(&self, is_en: bool) -> Option<String> {
        match self {
            UpdateStatus::Idle => None,
            UpdateStatus::Checking => Some(
                if is_en {
                    "Checking…"
                } else {
                    "Recherche…"
                }
                .to_string(),
            ),
            UpdateStatus::Deferred { manifest } => Some(if is_en {
                format!("Version {} ready after call", manifest.major)
            } else {
                format!("Version {} prête après l'appel", manifest.major)
            }),
            UpdateStatus::Downloading { percent, .. } => Some(if is_en {
                format!("Downloading {percent} %")
            } else {
                format!("Téléchargement {percent} %")
            }),
            UpdateStatus::Ready { .. } => Some(
                if is_en {
                    "New version ready"
                } else {
                    "Nouvelle version prête"
                }
                .to_string(),
            ),
            UpdateStatus::Installing { .. } => Some(
                if is_en {
                    "Restarting…"
                } else {
                    "Redémarrage…"
                }
                .to_string(),
            ),
            UpdateStatus::Current(_) => Some(if is_en { "Up to date" } else { "À jour" }.to_string()),
            UpdateStatus::Failed(_) => Some(
                if is_en {
                    "Failed, trying again later"
                } else {
                    "Échec, nouvel essai plus tard"
                }
                .to_string(),
            ),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReleaseLangNotes {
    /// One short line on top of a big version, what it is for (`shared/notes.ts` `Said.title`).
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub new: Vec<String>,
    #[serde(default)]
    pub better: Vec<String>,
    #[serde(default)]
    pub fixed: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RemoteReleaseNote {
    pub version: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub at: Option<String>,
    #[serde(default)]
    pub fr: ReleaseLangNotes,
    #[serde(default)]
    pub en: ReleaseLangNotes,
    /// Additional localized blocks (`es`, `es-419`, `pt`, `pt-PT`, `de`, `ja`, `zh-CN`, `zh-TW`, `ar`).
    #[serde(default)]
    pub i18n: std::collections::HashMap<String, ReleaseLangNotes>,
    /// Which apps each line is about, line for line with `fr` and `en` (`shared/notes.ts` `Release.on`).
    #[serde(default)]
    pub on: ReleaseLangNotes,
}

/// Is a line about this system's app? `os` as in `std::env::consts::OS`; one that names no app is about all of them.
fn is_for(on: Option<&String>, os: &str) -> bool {
    let own = if os == "macos" { "mac" } else { os };
    on.is_none_or(|names| names.split(' ').any(|n| n == "all" || n == "desktop" || n == own))
}

impl RemoteReleaseNote {
    /// True when at least one user-visible line remains after platform filtering.
    pub fn has_content(&self) -> bool {
        !self.en.new.is_empty()
            || !self.en.better.is_empty()
            || !self.en.fixed.is_empty()
            || !self.fr.new.is_empty()
            || !self.fr.better.is_empty()
            || !self.fr.fixed.is_empty()
    }

    /// Keeps the lines about this system's app: the other apps' are on the site.
    pub fn only_for(mut self, os: &str) -> Self {
        let keep = |lines: &mut Vec<String>, on: &[String]| {
            let mut at = 0;
            lines.retain(|_| {
                at += 1;
                is_for(on.get(at - 1), os)
            });
        };
        for said in [&mut self.fr, &mut self.en] {
            keep(&mut said.new, &self.on.new);
            keep(&mut said.better, &self.on.better);
            keep(&mut said.fixed, &self.on.fixed);
        }
        for said in self.i18n.values_mut() {
            keep(&mut said.new, &self.on.new);
            keep(&mut said.better, &self.on.better);
            keep(&mut said.fixed, &self.on.fixed);
        }
        self
    }
}

/// True when `notes` (already OS-filtered) contains at least one non-empty entry strictly newer
/// than `prev_seen` and already included in `running` (`prev_seen < v <= running`).
pub fn has_unseen_notes_for_app(notes: &[RemoteReleaseNote], prev_seen: u32, running: u32) -> bool {
    if running == 0 {
        return false;
    }
    notes.iter().any(|rn| {
        if !rn.has_content() {
            return false;
        }
        let v = parse_semver(&rn.version).0;
        v > prev_seen && v <= running
    })
}

/// Local cache path for the last verified `notes.json` so offline launches never fall back to ancient notes.
pub fn notes_cache_path() -> PathBuf {
    let mut p = dirs::cache_dir().unwrap_or_else(std::env::temp_dir);
    p.push("rooftop-native");
    let _ = std::fs::create_dir_all(&p);
    p.push("notes-cache.json");
    p
}

pub fn load_cached_release_notes_at(path: &Path, os: &str) -> Vec<RemoteReleaseNote> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(list) = serde_json::from_str::<Vec<RemoteReleaseNote>>(&raw) else {
        return Vec::new();
    };
    list.into_iter().map(|note| note.only_for(os)).collect()
}

pub fn load_cached_release_notes(os: &str) -> Vec<RemoteReleaseNote> {
    load_cached_release_notes_at(&notes_cache_path(), os)
}

pub fn save_cached_release_notes_at(path: &Path, raw_json: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, raw_json).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

/// Build a cache-busted URL (`?at=<unix_secs>`) for mutable feed files (`latest*.yml`, `notes.json`)
/// so intermediary proxies or CDN `max-age` headers never return a stale release manifest.
fn cache_busted_url(url: &str) -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if url.contains('?') {
        format!("{url}&at={secs}")
    } else {
        format!("{url}?at={secs}")
    }
}

/// Summary of every release between `from` (exclusive) and `to` (inclusive), merged into one view
/// so users jumping across multiple builds see a single packed changelog instead of many tiny cards.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackedReleaseSummary {
    pub from: u32,
    pub to: u32,
    pub release_count: usize,
    pub new_items: Vec<String>,
    pub better_items: Vec<String>,
    pub fixed_items: Vec<String>,
}

/// Lightweight language-resolved release entry used to compute packed update summaries.
#[derive(Debug, Clone)]
pub struct ReleaseSummaryEntry {
    pub version: u32,
    pub new_items: Vec<String>,
    pub better_items: Vec<String>,
    pub fixed_items: Vec<String>,
}

const MAX_PACKED_RELEASES: usize = 25;
const MAX_PACKED_ITEMS_PER_GROUP: usize = 24;

/// Count distinct releases strictly newer than `from_major` and at most `to_major` in `notes`.
pub fn count_releases_between(notes: &[RemoteReleaseNote], from_major: u32, to_major: u32) -> usize {
    if to_major <= from_major {
        return 0;
    }
    let mut seen = std::collections::HashSet::new();
    for rn in notes {
        let v = parse_semver(&rn.version).0;
        if v > from_major && v <= to_major {
            seen.insert(v);
        }
    }
    seen.len()
}

/// Merge and deduplicate bullets across all releases in `(from, to]` (newest first).
/// Returns `None` when fewer than 2 releases fall in the range or when all groups are empty.
pub fn build_packed_summary(
    entries: &[ReleaseSummaryEntry],
    from: u32,
    to: u32,
) -> Option<PackedReleaseSummary> {
    if from == 0 || to <= from {
        return None;
    }
    let mut in_range: Vec<&ReleaseSummaryEntry> = Vec::new();
    let mut seen_vers = std::collections::HashSet::new();
    for ent in entries {
        if ent.version > from && ent.version <= to && seen_vers.insert(ent.version) {
            in_range.push(ent);
        }
    }
    if in_range.len() < 2 {
        return None;
    }
    in_range.sort_by(|a, b| b.version.cmp(&a.version));
    let release_count = in_range.len();

    let mut new_items = Vec::new();
    let mut better_items = Vec::new();
    let mut fixed_items = Vec::new();
    let mut seen_new = std::collections::HashSet::new();
    let mut seen_better = std::collections::HashSet::new();
    let mut seen_fixed = std::collections::HashSet::new();
    let push_unique = |dst: &mut Vec<String>, seen: &mut std::collections::HashSet<String>, src: &[String]| {
        for item in src {
            let trimmed = item.trim();
            if !trimmed.is_empty()
                && dst.len() < MAX_PACKED_ITEMS_PER_GROUP
                && seen.insert(trimmed.to_string())
            {
                dst.push(trimmed.to_string());
            }
        }
    };

    for ent in in_range.iter().take(MAX_PACKED_RELEASES) {
        push_unique(&mut new_items, &mut seen_new, &ent.new_items);
        push_unique(&mut better_items, &mut seen_better, &ent.better_items);
        push_unique(&mut fixed_items, &mut seen_fixed, &ent.fixed_items);
    }

    if new_items.is_empty() && better_items.is_empty() && fixed_items.is_empty() {
        return None;
    }

    let actual_to = in_range.first().map(|e| e.version).unwrap_or(to);

    Some(PackedReleaseSummary {
        from,
        to: actual_to,
        release_count,
        new_items,
        better_items,
        fixed_items,
    })
}

/// Fetch dynamic release notes from `{updates_url}/notes.json` (matching `electron/updates.ts:updateNotes()`).
pub async fn fetch_release_notes(
    client: &reqwest::Client,
    updates_url: &str,
) -> Result<Vec<RemoteReleaseNote>> {
    let base_url = format!("{}/notes.json", updates_url.trim_end_matches('/'));
    let url = cache_busted_url(&base_url);
    let resp = client
        .get(&url)
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .header(reqwest::header::PRAGMA, "no-cache")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .with_context(|| format!("fetch {base_url}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!("notes.json HTTP {}", resp.status()));
    }
    let raw = resp.text().await.context("read notes.json")?;
    let list: Vec<RemoteReleaseNote> = serde_json::from_str(&raw).context("parse notes.json")?;
    if !list.is_empty() {
        save_cached_release_notes_at(&notes_cache_path(), &raw);
    }
    Ok(list.into_iter().map(|note| note.only_for(std::env::consts::OS)).collect())
}

pub fn short_ver(version: &str) -> &str {
    version.split('.').next().unwrap_or(version)
}

pub fn feed_filename_for(target_os: &str, target_arch: &str) -> &'static str {
    match (target_os, target_arch) {
        ("macos", "x86_64") => "latest-mac-x64.yml",
        ("macos", _) => "latest-mac.yml",
        ("windows", _) => "latest.yml",
        _ => "latest-linux.yml",
    }
}

pub fn feed_filename() -> &'static str {
    feed_filename_for(std::env::consts::OS, std::env::consts::ARCH)
}

pub fn updates_dir() -> PathBuf {
    let mut p = dirs::cache_dir()
        .or_else(dirs::data_local_dir)
        .or_else(|| dirs::home_dir().map(|h| h.join(".cache")))
        .unwrap_or_else(|| {
            // Last-resort per-user private subdir instead of bare world-writable temp_dir.
            #[cfg(unix)]
            {
                std::env::temp_dir().join(format!("rooftop-updates-{}", std::process::id()))
            }
            #[cfg(not(unix))]
            {
                std::env::temp_dir().join("rooftop-updates")
            }
        });
    p.push("rooftop-native");
    p.push("updates");
    let _ = std::fs::create_dir_all(&p);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700));
    }
    p
}

/// Build an HTTP client whose redirect policy refuses any cross-origin or HTTP-downgrade hop (fail-closed).
fn pinned_update_client(base_url: &str) -> Result<reqwest::Client> {
    let owned_base = base_url.to_string();
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 3 {
            return attempt.error("too many update redirects");
        }
        if !is_allowed_update_url(attempt.url().as_str(), &owned_base) {
            return attempt.error("update redirect escaped pinned HTTPS origin");
        }
        attempt.follow()
    });
    reqwest::Client::builder()
        .redirect(policy)
        .build()
        .context("build pinned update HTTP client")
}

const POST_QUIT_INSTALL_ERR_FILE: &str = "install-err.txt";

/// Read and clear any one-line diagnostic reason written by the native post-quit installer
/// (e.g. NSIS on Windows) when replacing the running binary failed.
pub fn consume_post_quit_install_error() -> Option<String> {
    consume_post_quit_install_error_in(&updates_dir())
}

pub fn consume_post_quit_install_error_in(dir: &Path) -> Option<String> {
    let path = dir.join(POST_QUIT_INSTALL_ERR_FILE);
    let raw = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let cleaned = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(160).collect::<String>())?;
    Some(cleaned)
}

/// Opened again while the version it asked for is being installed: the installer opens that one itself at the
/// end, and this one running would keep it from opening.
///
/// The installer takes a moment to say it is there. Until it does it has left no word either: it is waited for,
/// `INSTALLER_SIGNS_IN` at most, and only by an app that asked for an update it is not.
pub fn leaves_place_to_installer(pending: Option<&str>, current: &str, installer_at_work: impl Fn() -> bool) -> bool {
    let left_word = || updates_dir().join(POST_QUIT_INSTALL_ERR_FILE).exists();
    leaves_place_within(INSTALLER_SIGNS_IN, pending, current, installer_at_work, left_word)
}

const INSTALLER_SIGNS_IN: Duration = Duration::from_secs(3);

fn leaves_place_within(
    wait: Duration,
    pending: Option<&str>,
    current: &str,
    installer_at_work: impl Fn() -> bool,
    left_word: impl Fn() -> bool,
) -> bool {
    if !pending.is_some_and(|target| parse_semver(target) > parse_semver(current)) {
        return false;
    }
    let deadline = Instant::now() + wait;
    loop {
        // Its word first: it is written after its name is taken, so a word without the name is a dead installer.
        let has_word = left_word();
        if installer_at_work() {
            return true;
        }
        if has_word || Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(any(target_os = "windows", test))]
fn windows_install_dir_from_exe(exe: &Path, has_uninstaller: bool) -> Option<PathBuf> {
    if !has_uninstaller {
        return None;
    }
    let raw = exe.to_str()?;
    let (parent, file_name) = raw.rsplit_once(['\\', '/'])?;
    if parent.is_empty() || !file_name.eq_ignore_ascii_case("Rooftop.exe") {
        return None;
    }
    let normalized = parent.replace('/', "\\").to_ascii_lowercase();
    if normalized.contains("\\temp\\")
        || normalized.ends_with("\\temp")
        || normalized.contains("\\target\\")
        || normalized.ends_with("\\target")
    {
        return None;
    }
    Some(PathBuf::from(parent))
}

#[derive(Debug, Default, Clone)]
struct ManifestFileEntry {
    url: String,
    sha512: String,
    size: u64,
}

fn unquote_yaml(raw: &str) -> String {
    let t = raw.trim();
    if (t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')) {
        if t.len() >= 2 {
            return t[1..t.len() - 1].to_string();
        }
    }
    t.to_string()
}

fn url_origin(raw: &str) -> Option<String> {
    let (scheme, rest) = raw.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    Some(format!("{scheme}://{}", authority.to_ascii_lowercase()))
}

fn safe_update_filename(raw_url: &str) -> Option<&str> {
    let path_part = raw_url.split(['?', '#']).next().unwrap_or(raw_url);
    if path_part.contains('\\') {
        return None;
    }
    let name = path_part.rsplit('/').next()?;
    if name.is_empty() || name.len() > 128 || name.starts_with('.') || name.contains("..") {
        return None;
    }
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }
    Some(name)
}

fn is_allowed_update_url(full_url: &str, base_url: &str) -> bool {
    let Some(target_origin) = url_origin(full_url) else {
        return false;
    };
    let Some(base_origin) = url_origin(base_url) else {
        return false;
    };
    if target_origin != base_origin {
        return false;
    }
    if target_origin.starts_with("https://") {
        return true;
    }
    #[cfg(test)]
    {
        if target_origin.starts_with("http://127.0.0.1") || target_origin.starts_with("http://localhost") {
            return true;
        }
    }
    false
}

/// Parse an `electron-builder` style `latest*.yml` manifest and select the right artifact for the host OS/arch.
pub fn parse_update_manifest(yaml: &str, base_url: &str) -> Option<UpdateManifest> {
    parse_update_manifest_for(yaml, base_url, std::env::consts::OS, std::env::consts::ARCH)
}

pub fn parse_update_manifest_for(
    yaml: &str,
    base_url: &str,
    target_os: &str,
    target_arch: &str,
) -> Option<UpdateManifest> {
    let mut version = String::new();
    let mut top_path = String::new();
    let mut top_sha512 = String::new();
    let mut entries: Vec<ManifestFileEntry> = Vec::new();
    let mut in_files = false;
    let mut current: Option<ManifestFileEntry> = None;

    for raw_line in yaml.lines() {
        let line = raw_line.trim_end();
        if line.is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        let trimmed = line.trim();

        if indent == 0 {
            if let Some(ent) = current.take() {
                if !ent.url.is_empty() {
                    entries.push(ent);
                }
            }
            in_files = false;
            if let Some(rest) = trimmed.strip_prefix("version:") {
                version = unquote_yaml(rest);
            } else if let Some(rest) = trimmed.strip_prefix("path:") {
                top_path = unquote_yaml(rest);
            } else if let Some(rest) = trimmed.strip_prefix("sha512:") {
                top_sha512 = unquote_yaml(rest);
            } else if trimmed == "files:" {
                in_files = true;
            }
            continue;
        }

        if in_files {
            if let Some(rest) = trimmed.strip_prefix("- ") {
                if let Some(ent) = current.take() {
                    if !ent.url.is_empty() {
                        entries.push(ent);
                    }
                }
                let mut ent = ManifestFileEntry::default();
                if let Some(u) = rest.trim().strip_prefix("url:") {
                    ent.url = unquote_yaml(u);
                }
                current = Some(ent);
            } else if let Some(ref mut ent) = current {
                if let Some(u) = trimmed.strip_prefix("url:") {
                    ent.url = unquote_yaml(u);
                } else if let Some(s) = trimmed.strip_prefix("sha512:") {
                    ent.sha512 = unquote_yaml(s);
                } else if let Some(sz) = trimmed.strip_prefix("size:") {
                    ent.size = unquote_yaml(sz).parse().unwrap_or(0);
                }
            }
        }
    }
    if let Some(ent) = current.take() {
        if !ent.url.is_empty() {
            entries.push(ent);
        }
    }

    if version.is_empty() {
        return None;
    }

    let major: u32 = version.split('.').next()?.parse().ok()?;

    // Pick best matching file for this OS + architecture; NEVER fall back to a wrong-arch binary!
    let chosen = if !entries.is_empty() {
        pick_entry_for(&entries, target_os, target_arch)?
    } else if !top_path.is_empty() {
        let single = vec![ManifestFileEntry {
            url: top_path,
            sha512: top_sha512,
            size: 0,
        }];
        pick_entry_for(&single, target_os, target_arch)?
    } else {
        return None;
    };

    if chosen.sha512.trim().is_empty() {
        return None;
    }

    let full_url = if chosen.url.starts_with("http://") || chosen.url.starts_with("https://") {
        chosen.url
    } else {
        format!(
            "{}/{}",
            base_url.trim_end_matches('/'),
            chosen.url.trim_start_matches('/')
        )
    };
    if !is_allowed_update_url(&full_url, base_url) || safe_update_filename(&full_url).is_none() {
        return None;
    }

    Some(UpdateManifest {
        version,
        major,
        url: full_url,
        sha512: chosen.sha512,
        size: chosen.size,
    })
}

fn is_wrong_arch(url_low: &str, target_arch: &str) -> bool {
    let names_arm = url_low.contains("arm64") || url_low.contains("aarch64");
    let names_x64 = url_low.contains("x64")
        || url_low.contains("x86_64")
        || url_low.contains("amd64");
    if target_arch == "aarch64" {
        names_x64 && !names_arm
    } else {
        names_arm && !names_x64
    }
}

fn pick_entry_for(
    entries: &[ManifestFileEntry],
    target_os: &str,
    target_arch: &str,
) -> Option<ManifestFileEntry> {
    if entries.is_empty() {
        return None;
    }
    let score = |e: &ManifestFileEntry| -> Option<i32> {
        let u = e.url.to_ascii_lowercase();
        if is_wrong_arch(&u, target_arch) {
            return None;
        }
        let mut s = 0;
        match target_os {
            "macos" => {
                if u.ends_with(".zip") {
                    s += 100;
                } else if u.ends_with(".dmg") {
                    s += 10;
                }
                if target_arch == "aarch64" && (u.contains("arm64") || u.contains("aarch64")) {
                    s += 50;
                } else if target_arch != "aarch64" && (u.contains("x64") || u.contains("x86_64")) {
                    s += 50;
                }
            }
            "windows" => {
                if u.ends_with(".exe") {
                    s += 100;
                }
            }
            _ => {
                if u.ends_with(".appimage") {
                    s += 100;
                } else if u.ends_with(".tar.gz") {
                    s += 60;
                }
            }
        }
        Some(s)
    };

    entries
        .iter()
        .filter_map(|e| score(e).map(|sc| (sc, e)))
        .max_by_key(|(sc, _)| *sc)
        .map(|(_, e)| e.clone())
}

/// Fetch the platform update manifest with a single total deadline and cache-bypass headers/query
/// so startup and pre-install checks always observe the newest published release without stalling.
/// Retries once with `Connection: close` on transient transport/TLS/5xx failures (e.g. stale
/// keep-alive sockets or mid-flight TLS record errors) while respecting the overall deadline.
pub async fn check_manifest_with_timeout(
    client: &reqwest::Client,
    updates_url: &str,
    timeout: Duration,
) -> Result<UpdateManifest> {
    let base_feed_url = format!("{}/{}", updates_url.trim_end_matches('/'), feed_filename());
    let deadline = tokio::time::Instant::now() + timeout;
    const MAX_ATTEMPTS: usize = 2;

    let mut last_err: Option<anyhow::Error> = None;
    for attempt in 0..MAX_ATTEMPTS {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(last_err.unwrap_or_else(|| anyhow!("update feed {base_feed_url} timed out")));
        }
        let _ = client;
        let active_client = pinned_update_client(updates_url)?;
        let url = cache_busted_url(&base_feed_url);
        let mut req = active_client
            .get(&url)
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .header(reqwest::header::PRAGMA, "no-cache")
            .timeout(remaining);
        if attempt > 0 {
            req = req.header(reqwest::header::CONNECTION, "close");
        }
        let resp = match tokio::time::timeout_at(deadline, req.send()).await {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => {
                if e.is_timeout() {
                    return Err(anyhow!("update feed {base_feed_url} timed out"));
                }
                let err = anyhow!(e).context(format!("fetch update feed {base_feed_url}"));
                let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                if attempt + 1 < MAX_ATTEMPTS && rem >= Duration::from_millis(500) {
                    last_err = Some(err);
                    tokio::time::sleep(Duration::from_millis(250).min(rem / 2)).await;
                    continue;
                }
                return Err(err);
            }
            Err(_) => return Err(anyhow!("update feed {base_feed_url} timed out")),
        };
        if !is_allowed_update_url(resp.url().as_str(), updates_url) {
            return Err(anyhow!("update feed redirected outside pinned origin: {}", resp.url()));
        }
        if !resp.status().is_success() {
            let status = resp.status();
            let err = anyhow!("update feed HTTP {status}");
            let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
            if attempt + 1 < MAX_ATTEMPTS
                && is_retryable_http_status(status.as_u16())
                && rem >= Duration::from_millis(500)
            {
                last_err = Some(err);
                tokio::time::sleep(Duration::from_millis(250).min(rem / 2)).await;
                continue;
            }
            return Err(err);
        }
        let text = match tokio::time::timeout_at(deadline, resp.text()).await {
            Ok(Ok(t)) => t,
            Ok(Err(e)) => {
                if e.is_timeout() {
                    return Err(anyhow!("read update feed {base_feed_url} timed out"));
                }
                let err = anyhow!(e).context("read update feed");
                let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                if attempt + 1 < MAX_ATTEMPTS && rem >= Duration::from_millis(500) {
                    last_err = Some(err);
                    tokio::time::sleep(Duration::from_millis(250).min(rem / 2)).await;
                    continue;
                }
                return Err(err);
            }
            Err(_) => return Err(anyhow!("read update feed {base_feed_url} timed out")),
        };
        return parse_update_manifest(&text, updates_url)
            .ok_or_else(|| anyhow!("invalid update manifest at {base_feed_url}"));
    }
    Err(last_err.unwrap_or_else(|| anyhow!("fetch update feed {base_feed_url} failed")))
}

pub fn parse_semver(version: &str) -> (u32, u32, u32) {
    let clean = version.split(['-', '+']).next().unwrap_or(version).trim();
    let mut parts = clean.split('.');
    let maj = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let min = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let pat = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (maj, min, pat)
}

pub fn verify_sha512_base64(path: &Path, expected_b64: &str) -> Result<()> {
    let expected = expected_b64.trim();
    if expected.is_empty() {
        return Err(anyhow!("missing SHA-512 checksum for {}", name_of(path)));
    }
    let bytes = std::fs::read(path).with_context(|| format!("read {}", name_of(path)))?;
    let digest = Sha512::digest(&bytes);
    let actual = B64.encode(digest);
    if actual != expected {
        return Err(anyhow!(
            "SHA-512 mismatch for {}: expected {expected}, got {actual}",
            name_of(path)
        ));
    }
    Ok(())
}

const UPDATE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(1800);
const UPDATE_STALL_TIMEOUT: Duration = Duration::from_secs(45);
const UPDATE_DOWNLOAD_MAX_ATTEMPTS: usize = 3;
/// What a try has to add to the file to count as a step forward.
const UPDATE_PROGRESS_BYTES: u64 = 256 * 1024;

fn is_retryable_http_status(code: u16) -> bool {
    matches!(code, 408 | 429 | 500..=599)
}

/// The storage no longer has the announced file (it answers 403 for a missing one): a newer release replaced it.
#[derive(Debug)]
pub struct UpdateFileGone(reqwest::StatusCode);

impl std::fmt::Display for UpdateFileGone {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "download failed: HTTP {}", self.0)
    }
}

impl std::error::Error for UpdateFileGone {}

fn is_gone_http_status(code: u16) -> bool {
    matches!(code, 403 | 404 | 410)
}

enum DownloadAttemptErr {
    Retryable(anyhow::Error),
    Fatal(anyhow::Error),
}

const FINALIZE_RETRY_ATTEMPTS: usize = 12;

fn finalize_retry_delay(attempt: usize) -> Duration {
    Duration::from_millis(250 * ((attempt as u64) + 1).min(4))
}

#[cfg(any(target_os = "windows", test))]
const WINDOWS_SPAWN_RETRY_ATTEMPTS: usize = 6;

#[cfg(any(target_os = "windows", test))]
fn windows_spawn_retry_delay(attempt: usize) -> Duration {
    Duration::from_millis(250 * ((attempt as u64) + 1).min(4))
}

/// True when launching a freshly written Windows `.exe` hit a transient Defender/AV scan lock
/// (`ERROR_ACCESS_DENIED = 5` / `PermissionDenied` or `ERROR_SHARING_VIOLATION = 32`).
#[cfg(any(target_os = "windows", test))]
fn is_transient_windows_spawn_error(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::PermissionDenied || matches!(err.raw_os_error(), Some(5 | 32))
}

#[cfg(any(target_os = "windows", test))]
fn spawn_windows_installer_with_retry<T, F, S>(mut spawn: F, mut sleep: S) -> std::io::Result<T>
where
    F: FnMut() -> std::io::Result<T>,
    S: FnMut(Duration),
{
    let mut last_err = None;
    for attempt in 0..WINDOWS_SPAWN_RETRY_ATTEMPTS {
        match spawn() {
            Ok(child) => return Ok(child),
            Err(err) => {
                let retryable = is_transient_windows_spawn_error(&err);
                last_err = Some(err);
                if !retryable || attempt + 1 >= WINDOWS_SPAWN_RETRY_ATTEMPTS {
                    break;
                }
                sleep(windows_spawn_retry_delay(attempt));
            }
        }
    }
    Err(last_err.expect("at least one spawn attempt"))
}

async fn finalize_update_file(part_path: &Path, final_path: &Path) -> Result<()> {
    // On Windows, Defender real-time scanning can hold a handle on a freshly flushed
    // `.exe.part` file for several seconds right before rename (~9.5 s total budget).
    let mut last_err = None;
    for attempt in 0..FINALIZE_RETRY_ATTEMPTS {
        let _ = tokio::fs::remove_file(final_path).await;
        match tokio::fs::rename(part_path, final_path).await {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt + 1 < FINALIZE_RETRY_ATTEMPTS {
                    tokio::time::sleep(finalize_retry_delay(attempt)).await;
                }
            }
        }
    }
    let err = last_err.unwrap();
    let kind = err.kind();
    let code = err.raw_os_error();
    Err(err).with_context(|| {
        format!(
            "finalize update artifact after {FINALIZE_RETRY_ATTEMPTS} attempts ({kind:?}, os={code:?})"
        )
    })
}

/// The hash and the length of what is already there of the file. Nothing, when it cannot be a beginning of it.
async fn hash_part(part_path: &Path, size: u64) -> (Sha512, u64) {
    use tokio::io::AsyncReadExt;
    let fresh = || (Sha512::new(), 0);
    let Ok(mut file) = tokio::fs::File::open(part_path).await else {
        return fresh();
    };
    let len = file.metadata().await.map_or(0, |m| m.len());
    if len == 0 || size == 0 || len >= size {
        return fresh();
    }
    let mut hasher = Sha512::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut read = 0u64;
    loop {
        match file.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                hasher.update(&buf[..n]);
                read += n as u64;
            }
            Err(_) => return fresh(),
        }
    }
    if read == len { (hasher, len) } else { fresh() }
}

/// Where the part sent begins: 100 for `bytes 100-199/200`.
fn content_range_start(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let raw = headers.get(reqwest::header::CONTENT_RANGE)?.to_str().ok()?;
    raw.strip_prefix("bytes ")?.split('-').next()?.trim().parse().ok()
}

async fn part_len(part_path: &Path) -> u64 {
    tokio::fs::metadata(part_path).await.map_or(0, |m| m.len())
}

async fn download_and_verify_once<F>(
    client: &reqwest::Client,
    manifest: &UpdateManifest,
    part_path: &Path,
    final_path: &Path,
    on_progress: &mut F,
) -> std::result::Result<PathBuf, DownloadAttemptErr>
where
    F: FnMut(u8) + Send,
{
    // What an earlier try already wrote is kept: a slow or cut connection goes on from there.
    let (mut hasher, had) = hash_part(part_path, manifest.size).await;
    let pinned_origin = url_origin(&manifest.url)
        .ok_or_else(|| DownloadAttemptErr::Fatal(anyhow!("invalid update artifact URL")))?;
    let _ = client;
    let active_client = pinned_update_client(&pinned_origin).map_err(DownloadAttemptErr::Fatal)?;
    let mut req = active_client.get(&manifest.url).timeout(UPDATE_DOWNLOAD_TIMEOUT);
    if had > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={had}-"));
    }

    let mut resp = tokio::time::timeout(UPDATE_STALL_TIMEOUT, req.send())
    .await
    .map_err(|_| DownloadAttemptErr::Retryable(anyhow!("download {} timed out", manifest.url)))?
    .with_context(|| format!("download {}", manifest.url))
    .map_err(DownloadAttemptErr::Retryable)?;
    if !is_allowed_update_url(resp.url().as_str(), &pinned_origin) {
        return Err(DownloadAttemptErr::Fatal(anyhow!(
            "update download redirected outside pinned origin: {}",
            resp.url()
        )));
    }
    if !resp.status().is_success() {
        let status = resp.status();
        if is_gone_http_status(status.as_u16()) {
            return Err(DownloadAttemptErr::Fatal(UpdateFileGone(status).into()));
        }
        if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            let _ = tokio::fs::remove_file(part_path).await;
            return Err(DownloadAttemptErr::Retryable(anyhow!("download failed: HTTP {status}")));
        }
        let err = anyhow!("download failed: HTTP {status}");
        return Err(if is_retryable_http_status(status.as_u16()) {
            DownloadAttemptErr::Retryable(err)
        } else {
            DownloadAttemptErr::Fatal(err)
        });
    }

    // A server that does not know how to go on sends the whole file again.
    let goes_on = had > 0
        && resp.status() == reqwest::StatusCode::PARTIAL_CONTENT
        && content_range_start(resp.headers()) == Some(had);
    if had > 0 && !goes_on {
        if resp.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            let _ = tokio::fs::remove_file(part_path).await;
            return Err(DownloadAttemptErr::Retryable(anyhow!("download resumed at the wrong place")));
        }
        hasher = Sha512::new();
    }
    let mut downloaded: u64 = if goes_on { had } else { 0 };
    let total = resp.content_length().map_or(manifest.size, |left| left + downloaded);
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(goes_on)
        .truncate(!goes_on)
        .open(part_path)
        .await
        .with_context(|| format!("create {}", name_of(part_path)))
        .map_err(DownloadAttemptErr::Fatal)?;

    let mut last_pct: u8 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    use tokio::io::AsyncWriteExt;
    loop {
        let next = match tokio::time::timeout(UPDATE_STALL_TIMEOUT, resp.chunk()).await {
            Ok(next) => next.context("read download chunk"),
            Err(_) => Err(anyhow!("download stalled (no data for 45s)")),
        };
        let bytes = match next {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break,
            Err(e) => {
                // On disk before the next try looks at what is there.
                let _ = file.flush().await;
                return Err(DownloadAttemptErr::Retryable(e));
            }
        };
        hasher.update(&bytes);
        file.write_all(&bytes)
            .await
            .context("write update chunk")
            .map_err(DownloadAttemptErr::Fatal)?;
        downloaded += bytes.len() as u64;
        if total > 0 {
            let pct = ((downloaded.saturating_mul(100)) / total).min(100) as u8;
            if pct != last_pct
                && (pct == 100 || last_emit.elapsed() >= Duration::from_millis(200))
            {
                last_pct = pct;
                last_emit = Instant::now();
                on_progress(pct);
            }
        }
    }
    file.flush()
        .await
        .context("flush update artifact")
        .map_err(DownloadAttemptErr::Fatal)?;
    drop(file);

    let expected_sha = manifest.sha512.trim();
    if expected_sha.is_empty() {
        let _ = tokio::fs::remove_file(part_path).await;
        return Err(DownloadAttemptErr::Fatal(anyhow!(
            "Mise à jour refusée (empreinte SHA-512 absente)"
        )));
    }
    let actual = B64.encode(hasher.finalize());
    if actual != expected_sha {
        let _ = tokio::fs::remove_file(part_path).await;
        return Err(DownloadAttemptErr::Retryable(anyhow!(
            "Mise à jour corrompue (SHA-512 invalide)"
        )));
    }

    finalize_update_file(part_path, final_path)
        .await
        .map_err(DownloadAttemptErr::Fatal)?;
    on_progress(100);
    Ok(final_path.to_path_buf())
}

/// Stream-download the update artifact into `<cache>/rooftop-native/updates/`, verifying SHA-512 on the fly.
/// When its file is gone, the feed is read once more and what it announces now is downloaded instead.
/// Returns the version downloaded; `on_progress` is told which one it is about.
pub async fn download_and_verify<F>(
    client: &reqwest::Client,
    updates_url: &str,
    manifest: &UpdateManifest,
    on_progress: F,
) -> Result<(String, PathBuf)>
where
    F: FnMut(&str, u8) + Send,
{
    let dir = updates_dir();
    download_current_in(client, updates_url, manifest, &dir, on_progress).await
}

const GONE_FEED_TIMEOUT: Duration = Duration::from_secs(15);

/// Is `fresh` worth downloading once the file of `gone` is missing? Never an older version: `gone` was already
/// checked to be newer than the running and the staged ones.
fn replaces_gone(gone: &UpdateManifest, fresh: &UpdateManifest) -> bool {
    parse_semver(&fresh.version) >= parse_semver(&gone.version)
        && (fresh.version != gone.version || fresh.url != gone.url || fresh.sha512 != gone.sha512)
}

async fn download_current_in<F>(
    client: &reqwest::Client,
    updates_url: &str,
    manifest: &UpdateManifest,
    dir: &Path,
    mut on_progress: F,
) -> Result<(String, PathBuf)>
where
    F: FnMut(&str, u8) + Send,
{
    let gone = match download_and_verify_in(client, manifest, dir, |pct| on_progress(&manifest.version, pct)).await {
        Ok(path) => return Ok((manifest.version.clone(), path)),
        Err(e) if e.is::<UpdateFileGone>() => e,
        Err(e) => return Err(e),
    };
    let fresh = match check_manifest_with_timeout(client, updates_url, GONE_FEED_TIMEOUT).await {
        Ok(fresh) => fresh,
        Err(e) => {
            rooftop_core::diag::log(format!("update {} gone, feed not read again: {e:#}", manifest.version));
            return Err(gone);
        }
    };
    if !replaces_gone(manifest, &fresh) {
        rooftop_core::diag::log(format!(
            "update {} gone, feed says {}: left to the next check",
            manifest.version, fresh.version
        ));
        return Err(gone);
    }
    rooftop_core::diag::log(format!("update {} gone, downloading {} instead", manifest.version, fresh.version));
    let path = download_and_verify_in(client, &fresh, dir, |pct| on_progress(&fresh.version, pct)).await?;
    Ok((fresh.version, path))
}

/// Stream-download the update artifact into a caller-supplied directory, verifying SHA-512 on the fly
/// and pruning older files only inside `dir` (keeps tests isolated from the live user update cache).
pub async fn download_and_verify_in<F>(
    client: &reqwest::Client,
    manifest: &UpdateManifest,
    dir: &Path,
    mut on_progress: F,
) -> Result<PathBuf>
where
    F: FnMut(u8) + Send,
{
    let _ = tokio::fs::create_dir_all(dir).await;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    let filename = safe_update_filename(&manifest.url)
        .ok_or_else(|| anyhow!("unsafe update artifact filename"))?;
    let final_path = dir.join(filename);

    // Reuse already verified regular-file artifact if present on disk
    if std::fs::symlink_metadata(&final_path).is_ok_and(|m| m.file_type().is_file())
        && !manifest.sha512.is_empty()
        && verify_sha512_base64(&final_path, &manifest.sha512).is_ok()
    {
        record_verified_artifact(&final_path, &manifest.version, &manifest.sha512);
        on_progress(100);
        return Ok(final_path);
    }

    let part_path = dir.join(format!("{filename}.part"));
    // A try that brought the file further is not a failure: only tries in vain are counted.
    let mut attempt = 0;
    loop {
        attempt += 1;
        let had = part_len(&part_path).await;
        match download_and_verify_once(client, manifest, &part_path, &final_path, &mut on_progress)
            .await
        {
            Ok(path) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
                }
                record_verified_artifact(&path, &manifest.version, &manifest.sha512);
                // Prune older artifacts in updates dir
                if let Ok(mut rd) = tokio::fs::read_dir(&dir).await {
                    while let Ok(Some(entry)) = rd.next_entry().await {
                        let p = entry.path();
                        if p != path {
                            let _ = tokio::fs::remove_file(p).await;
                        }
                    }
                }
                return Ok(path);
            }
            Err(DownloadAttemptErr::Fatal(e)) => {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(e);
            }
            Err(DownloadAttemptErr::Retryable(e)) => {
                if part_len(&part_path).await >= had + UPDATE_PROGRESS_BYTES {
                    attempt = 1;
                }
                if attempt < UPDATE_DOWNLOAD_MAX_ATTEMPTS {
                    rooftop_core::diag::log(format!(
                        "update download attempt {attempt}/{UPDATE_DOWNLOAD_MAX_ATTEMPTS} failed: {e}; retrying"
                    ));
                    tokio::time::sleep(Duration::from_millis(1500 * attempt as u64)).await;
                } else {
                    return Err(e);
                }
            }
        }
    }
}

/// Puts the new app in place of this one once it has quit, then opens it (macOS).
#[cfg(any(target_os = "macos", all(test, unix)))]
const MAC_INSTALL_SCRIPT: &str = r#"
set -eu
PID="$1"
ZIP="$2"
DEST="$3"
CUR_VER="$4"
EXPECTED_SHA="$5"
STAGE_DIR="$6"
ERR_FILE="$7"
FROM="$8"
TMP=""
STEP=prepare
# Stopped halfway: the next launch reads at which step, and the app that quit for this is opened again,
# not another version installed elsewhere unless the first is gone (it ran from an ejected disk image).
finish() {
  CODE=$?
  trap - EXIT
  rm -rf "$TMP" "$STAGE_DIR" || true
  if [ "$CODE" -ne 0 ]; then
    printf 'mac_%s\n' "$STEP" > "$ERR_FILE" || true
    if [ -n "$FROM" ] && [ -d "$FROM" ]; then open -n "$FROM" || true
    elif [ -d "$DEST" ]; then open -n "$DEST" || true; fi
  fi
  exit "$CODE"
}
trap finish EXIT
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rooftop-update.XXXXXX")"
while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
STEP=checksum
# Re-verify SHA-512 immediately before extraction (defeats same-user swap during process exit).
ACTUAL_SHA="$(/usr/bin/openssl dgst -sha512 -binary "$ZIP" | /usr/bin/openssl base64 -A)"
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || exit 1
STEP=contents
# Defense-in-depth: reject traversal, absolute paths, and ANY symlink/special mode BEFORE ditto runs.
ZIP_NAMES="$(/usr/bin/zipinfo -1 "$ZIP")"
[ -n "$ZIP_NAMES" ] || exit 1
printf '%s\n' "$ZIP_NAMES" | /usr/bin/awk '
  /^\// || /^\\/ || /(^|\/)\.\.(\/|$)/ || !/^Rooftop\.app(\/|$)/ { exit 1 }
'
ZIP_MODES="$(/usr/bin/zipinfo -s "$ZIP")"
[ -n "$ZIP_MODES" ] || exit 1
printf '%s\n' "$ZIP_MODES" | /usr/bin/awk '
  $1 ~ /^[?a-zA-Z-][rwxstST-]{9}$/ {
    seen++
    c = substr($1, 1, 1)
    if (c != "-" && c != "d") exit 1
  }
  END { if (seen < 1) exit 1 }
'
STEP=extract
ditto -xk "$ZIP" "$TMP"
# Verify zero symlinks exist anywhere in the extracted tree before codesign.
[ -z "$(find "$TMP" -type l -print -quit)" ] || exit 1
SRC="$(find "$TMP" -maxdepth 2 -type d -name 'Rooftop.app' -print -quit)"
[ -n "$SRC" ] && [ ! -L "$SRC" ] || exit 1
STEP=signature
codesign --verify --strict --deep -R='anchor apple generic and identifier "gg.rooftop.Rooftop" and certificate leaf[subject.OU] = VP9U3RSL2K' "$SRC"
STEP=version
# Anti-rollback: verify the signed bundle's Info.plist CFBundleShortVersionString is strictly newer than CUR_VER.
NEW_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$SRC/Contents/Info.plist" 2>/dev/null || true)"
[ -n "$NEW_VER" ] || exit 1
/usr/bin/awk -v cur="$CUR_VER" -v nw="$NEW_VER" 'BEGIN {
  sub(/^v/, "", cur); sub(/^v/, "", nw);
  n1 = split(cur, a, "."); n2 = split(nw, b, ".");
  m = (n1 > n2 ? n1 : n2);
  for (i = 1; i <= m; i++) {
    ai = (i <= n1 ? a[i] + 0 : 0);
    bi = (i <= n2 ? b[i] + 0 : 0);
    if (bi > ai) exit 0;
    if (bi < ai) exit 1;
  }
  exit 1;
}'
STEP=replace
BACKUP="${DEST}.old"
# Left alone there, it is the only app this Mac still has.
if [ -d "$BACKUP" ] && [ ! -e "$DEST" ]; then mv "$BACKUP" "$DEST"; fi
rm -rf "$BACKUP"
if [ -d "$DEST" ]; then mv "$DEST" "$BACKUP"; fi
if mv "$SRC" "$DEST"; then
  rm -rf "$BACKUP"
else
  # What was copied of the new app goes first, or the old one would be put inside it.
  if [ -d "$BACKUP" ]; then
    case "$DEST" in
      /*[!/].app) rm -rf "$DEST" || true; if [ ! -e "$DEST" ]; then mv "$BACKUP" "$DEST"; fi ;;
    esac
  fi
  exit 1
fi
STEP=open
open -n "$DEST"
"#;

/// Atomically apply the verified update artifact and relaunch Rooftop.
/// `current_version` MUST be the running application's real version (e.g. `crate::version::pkg_version()`),
/// never `rooftop-net`'s internal `0.1.0` crate version.
/// Returns `Ok(())` immediately after spawning the replacement process so the caller can quit cleanly.
pub fn install_and_relaunch(artifact_path: &Path, current_version: &str) -> Result<()> {
    let verified = verify_staged_artifact_before_launch(artifact_path, current_version)?;
    let pid = std::process::id().to_string();

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let name_low = artifact_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if let Some(appimage_str) = std::env::var("APPIMAGE").ok().filter(|s| !s.is_empty()) {
            let target = PathBuf::from(&appimage_str);
            let staged = target.with_extension("AppImage.new");
            copy_verified_regular_file(artifact_path, &verified.sha512, &staged)
                .context("stage verified AppImage")?;
            let _ = std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
            std::fs::rename(&staged, &target).context("replace AppImage")?;
            std::process::Command::new(&target)
                .env("ROOFTOP_REPLACES", &pid)
                .spawn()
                .context("relaunch AppImage")?;
            return Ok(());
        }

        if name_low.ends_with(".appimage") {
            // Copy out of the pruned updates cache into a durable per-user path with single-pass SHA-512 verification.
            let install_dir = dirs::home_dir()
                .map(|h| h.join(".local").join("bin"))
                .unwrap_or_else(updates_dir);
            let _ = std::fs::create_dir_all(&install_dir);
            let dest = install_dir.join("Rooftop.AppImage");
            let staged = install_dir.join("Rooftop.AppImage.new");
            copy_verified_regular_file(artifact_path, &verified.sha512, &staged)
                .context("stage verified AppImage")?;
            std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755))
                .context("chmod staged AppImage")?;
            std::fs::rename(&staged, &dest).context("replace durable AppImage")?;
            std::process::Command::new(&dest)
                .env("ROOFTOP_REPLACES", &pid)
                .spawn()
                .context("launch AppImage")?;
            return Ok(());
        }

        // Unpacked native Linux binary or .tar.gz archive
        let cur_exe = std::env::current_exe().context("resolve current_exe")?;
        let staged = cur_exe.with_extension("new");
        if name_low.ends_with(".tar.gz") {
            let extract_dir = updates_dir().join("extract");
            let _ = std::fs::remove_dir_all(&extract_dir);
            std::fs::create_dir_all(&extract_dir)?;
            let _ = std::fs::set_permissions(&extract_dir, std::fs::Permissions::from_mode(0o700));
            let extracted = extract_dir.join("rooftop-native");
            extract_single_binary_from_targz(artifact_path, &verified.sha512, &extracted)?;
            let meta = std::fs::symlink_metadata(&extracted).context("inspect extracted binary")?;
            if !meta.is_file() || meta.file_type().is_symlink() {
                return Err(anyhow!("Extracted update binary is not a regular file"));
            }
            std::fs::copy(&extracted, &staged).context("copy extracted binary")?;
        } else {
            copy_verified_regular_file(artifact_path, &verified.sha512, &staged)
                .context("stage verified Linux binary")?;
        }
        let _ = std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
        let backup = cur_exe.with_extension("old");
        let _ = std::fs::remove_file(&backup);
        std::fs::rename(&cur_exe, &backup).context("move current exe aside")?;
        if let Err(e) = std::fs::rename(&staged, &cur_exe) {
            let _ = std::fs::rename(&backup, &cur_exe);
            return Err(e.into());
        }
        let _ = std::fs::remove_file(&backup);
        std::process::Command::new(&cur_exe)
            .env("ROOFTOP_REPLACES", &pid)
            .spawn()
            .context("relaunch updated binary")?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        use std::io::{Read, Seek};
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::process::CommandExt;

        // Hold a FILE_SHARE_READ-only handle across SHA-512, Authenticode, PE FileVersion, and CreateProcess
        // so another local process cannot overwrite or swap the installer between verification and launch.
        const FILE_SHARE_READ: u32 = 0x0000_0001;
        let mut locked = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(artifact_path)
            .context("lock update installer for verification")?;
        let mut hasher = Sha512::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = locked.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        if B64.encode(hasher.finalize()) != verified.sha512.trim() {
            return Err(anyhow!(
                "Windows update installer SHA-512 mismatch under read lock (possible TOCTOU tampering)"
            ));
        }
        locked.rewind()?;
        verify_windows_authenticode(artifact_path, &locked, current_version)?;
        // Clear any stale install-error marker before launching the silent installer.
        let _ = std::fs::remove_file(updates_dir().join(POST_QUIT_INSTALL_ERR_FILE));
        // CREATE_NO_WINDOW (0x08000000): run NSIS silent update without flashing a console.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = std::process::Command::new(artifact_path);
        cmd.args(["/S", "--updated", "--force-run"])
            .env("ROOFTOP_REPLACES", &pid)
            .creation_flags(CREATE_NO_WINDOW);
        if let Ok(cur_exe) = std::env::current_exe() {
            let has_uninstaller = cur_exe
                .parent()
                .is_some_and(|p| p.join("Uninstall Rooftop.exe").exists());
            if let Some(install_dir) = windows_install_dir_from_exe(&cur_exe, has_uninstaller) {
                cmd.env("ROOFTOP_INSTALL_DIR", install_dir);
            }
        }
        spawn_windows_installer_with_retry(|| cmd.spawn(), std::thread::sleep)
            .with_context(|| "launch Windows silent installer")?;
        drop(locked);
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;

        // Inspect every ZIP Central Directory & Local File Header BEFORE spawning the updater helper
        // (rejects symlinks, special files, traversal, and CD/LFH mismatches while verifying SHA-512),
        // then stage those exact verified bytes into a private 0700 directory.
        let verified_zip_bytes = verify_macos_zip_safe(artifact_path, &verified.sha512)?;
        let stage_dir = updates_dir().join(format!("mac-stage-{pid}"));
        let _ = std::fs::remove_dir_all(&stage_dir);
        std::fs::create_dir_all(&stage_dir).context("create macOS private staging dir")?;
        std::fs::set_permissions(&stage_dir, std::fs::Permissions::from_mode(0o700))
            .context("chmod macOS private staging dir")?;
        let staged_zip = stage_dir.join("update.zip");
        std::fs::write(&staged_zip, &verified_zip_bytes).context("write verified macOS update zip")?;
        std::fs::set_permissions(&staged_zip, std::fs::Permissions::from_mode(0o600))
            .context("chmod verified macOS update zip")?;

        let cur_exe = std::env::current_exe().context("resolve current_exe")?;
        // Walk up Rooftop.app/Contents/MacOS/Rooftop -> Rooftop.app; fall back to /Applications/Rooftop.app
        // when running from a read-only DMG mount (/Volumes/...) or macOS App Translocation.
        let detected_app = cur_exe
            .ancestors()
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
            .map(Path::to_path_buf);
        let target_app = match detected_app {
            Some(ref p)
                if !p.starts_with("/Volumes/")
                    && !p.to_string_lossy().contains("AppTranslocation") =>
            {
                p.clone()
            }
            _ => PathBuf::from("/Applications/Rooftop.app"),
        };
        let err_file = updates_dir().join(POST_QUIT_INSTALL_ERR_FILE);
        let _ = std::fs::remove_file(&err_file);
        std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(MAC_INSTALL_SCRIPT)
            .arg("rooftop-updater")
            .arg(&pid)
            .arg(&staged_zip)
            .arg(&target_app)
            .arg(current_version)
            .arg(verified.sha512.trim())
            .arg(&stage_dir)
            .arg(&err_file)
            .arg(detected_app.as_deref().unwrap_or(Path::new("")))
            .spawn()
            .context("spawn macOS updater helper")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installing_status_labels_are_localized() {
        let st = UpdateStatus::Installing {
            version: "1167.0.0".into(),
        };
        assert_eq!(st.short_label(false).as_deref(), Some("Redémarrage…"));
        assert_eq!(st.short_label(true).as_deref(), Some("Restarting…"));
    }

    #[test]
    fn parses_notes_json_with_and_without_title() {
        let json = r#"[
          {"version":"1101","date":"2026-12-11","fr":{"title":"Les espaces arrivent","new":["Un"]},"en":{"title":"Spaces are here","new":["One"]},"hero":{"picture":"x.webp"}},
          {"version":"905","date":"2026-12-11","fr":{"fixed":["Deux"]},"en":{"fixed":["Two"]}}
        ]"#;
        let list: Vec<RemoteReleaseNote> = serde_json::from_str(json).expect("parse notes.json");
        assert_eq!(list[0].fr.title.as_deref(), Some("Les espaces arrivent"));
        assert_eq!(list[0].en.new, vec!["One".to_string()]);
        assert_eq!(list[1].fr.title, None);
        assert_eq!(list[1].en.fixed, vec!["Two".to_string()]);
    }

    #[test]
    fn a_note_keeps_only_the_lines_about_this_systems_app() {
        let json = r#"{"version":"3000","date":"2026-12-23",
          "on":{"new":["phones","desktop","all"],"fixed":["linux","web mac"]},
          "fr":{"new":["Tel","Ordi","Tous"],"fixed":["Linux","Mac"],"better":["Sans nom"]},
          "en":{"new":["Phone","Desk","All"],"fixed":["Linux","Mac"],"better":["Unnamed"]},
          "i18n":{"ja":{"new":["電話","デスクトップ","全員"],"fixed":["Linux用","Mac用"],"better":["共通"]}}}"#;
        let note: RemoteReleaseNote = serde_json::from_str(json).expect("parse a note");
        let linux = note.clone().only_for("linux");
        assert_eq!(linux.en.new, ["Desk", "All"]);
        assert_eq!(linux.fr.new, ["Ordi", "Tous"]);
        assert_eq!(linux.en.fixed, ["Linux"]);
        assert_eq!(linux.en.better, ["Unnamed"]);
        assert_eq!(linux.i18n.get("ja").unwrap().new, ["デスクトップ", "全員"]);
        assert_eq!(linux.i18n.get("ja").unwrap().fixed, ["Linux用"]);
        assert_eq!(note.clone().only_for("macos").en.fixed, ["Mac"]);
        assert!(note.only_for("windows").en.fixed.is_empty());
    }

    #[test]
    fn silent_builds_without_new_notes_never_flag_unseen_and_cache_roundtrips() {
        let json = r#"[
          {"version":"3520","date":"2026-12-26","on":{"new":["desktop"]},"fr":{"new":["Futur."]},"en":{"new":["Future."]}},
          {"version":"3412","date":"2026-12-25","on":{"fixed":["desktop"]},"fr":{"fixed":["Fix réel."]},"en":{"fixed":["Real fix."]}},
          {"version":"3410","date":"2026-12-25","on":{"new":["ios"]},"fr":{"new":["iOS seul."]},"en":{"new":["iOS only."]}}
        ]"#;
        let tmp = std::env::temp_dir().join(format!("rooftop-notes-cache-{}.json", std::process::id()));
        save_cached_release_notes_at(&tmp, json);
        let loaded = load_cached_release_notes_at(&tmp, "linux");
        let _ = std::fs::remove_file(&tmp);

        // Build jumped 3500 -> 3508 with newest desktop note at 3412: NO unseen notes, NO popup!
        assert!(!has_unseen_notes_for_app(&loaded, 3500, 3508));
        // Build jumped 3400 -> 3508: 3412 IS unseen -> true!
        assert!(has_unseen_notes_for_app(&loaded, 3400, 3508));
        // iOS-only note 3410 never counts as unseen on desktop!
        assert!(!has_unseen_notes_for_app(&loaded, 3405, 3411));
        // Future note 3520 (> running 3508) never counts as unseen!
        assert!(!has_unseen_notes_for_app(&loaded, 3412, 3508));
    }

    #[test]
    fn parses_windows_latest_yml() {
        let yaml = r#"
version: 450.0.0
files:
  - url: rooftop-450.0.0-windows-setup.exe
    sha512: abcdef123456==
    size: 18452011
path: rooftop-450.0.0-windows-setup.exe
sha512: abcdef123456==
releaseDate: '2026-12-05T19:00:00.000Z'
"#;
        let m = parse_update_manifest_for(yaml, "https://dl.rooftop.gg", "windows", "x86_64")
            .expect("parse windows manifest");
        assert_eq!(m.version, "450.0.0");
        assert_eq!(m.major, 450);
        assert_eq!(m.url, "https://dl.rooftop.gg/rooftop-450.0.0-windows-setup.exe");
        assert_eq!(m.sha512, "abcdef123456==");
        assert_eq!(m.size, 18452011);
    }

    #[test]
    fn parses_macos_multi_arch_zip_only() {
        let yaml = r#"
version: 451.0.0
files:
  - url: rooftop-451.0.0-mac-arm64.zip
    sha512: ARM64SHA==
    size: 14200000
  - url: rooftop-451.0.0-mac-x64.zip
    sha512: X64SHA==
    size: 14900000
path: rooftop-451.0.0-mac-arm64.zip
sha512: ARM64SHA==
"#;
        let arm = parse_update_manifest_for(yaml, "https://dl.rooftop.gg/", "macos", "aarch64")
            .expect("arm64 mac");
        assert_eq!(arm.url, "https://dl.rooftop.gg/rooftop-451.0.0-mac-arm64.zip");
        assert_eq!(arm.sha512, "ARM64SHA==");

        let x64 = parse_update_manifest_for(yaml, "https://dl.rooftop.gg", "macos", "x86_64")
            .expect("x64 mac");
        assert_eq!(x64.url, "https://dl.rooftop.gg/rooftop-451.0.0-mac-x64.zip");
        assert_eq!(x64.sha512, "X64SHA==");
    }

    #[test]
    fn parses_linux_appimage_manifest() {
        let yaml = r#"
version: '452.0.0'
files:
  - url: rooftop-452.0.0-linux-x86_64.AppImage
    sha512: LINUXSHA==
    size: 21500000
"#;
        let lin = parse_update_manifest_for(yaml, "https://dl.rooftop.gg", "linux", "x86_64")
            .expect("linux appimage");
        assert_eq!(lin.major, 452);
        assert_eq!(lin.url, "https://dl.rooftop.gg/rooftop-452.0.0-linux-x86_64.AppImage");
    }

    #[test]
    fn verifies_sha512_base64_and_rejects_tampering() {
        let tmp = std::env::temp_dir().join(format!("rooftop-sha-test-{}.bin", std::process::id()));
        std::fs::write(&tmp, b"rooftop-native-binary-payload").unwrap();
        let expected = B64.encode(Sha512::digest(b"rooftop-native-binary-payload"));
        assert!(verify_sha512_base64(&tmp, &expected).is_ok());
        assert!(verify_sha512_base64(&tmp, "WRONGHASH==").is_err());
        assert!(verify_sha512_base64(&tmp, "").is_err());
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn rejects_unsigned_http_cross_origin_and_traversal_manifests() {
        let missing_sha = "version: 999.0.0\nfiles:\n  - url: rooftop-999.0.0-linux-x86_64.AppImage\n    size: 100\n";
        assert!(parse_update_manifest_for(missing_sha, "https://dl.rooftop.gg", "linux", "x86_64").is_none());

        let cross_origin = "version: 999.0.0\nfiles:\n  - url: https://evil.example/rooftop-999.0.0-linux-x86_64.AppImage\n    sha512: ABC==\n";
        assert!(parse_update_manifest_for(cross_origin, "https://dl.rooftop.gg", "linux", "x86_64").is_none());

        let http_downgrade = "version: 999.0.0\nfiles:\n  - url: http://dl.rooftop.gg/rooftop-999.0.0-linux-x86_64.AppImage\n    sha512: ABC==\n";
        assert!(parse_update_manifest_for(http_downgrade, "https://dl.rooftop.gg", "linux", "x86_64").is_none());

        let win_traversal = "version: 999.0.0\nfiles:\n  - url: ..\\..\\evil.exe\n    sha512: ABC==\n";
        assert!(parse_update_manifest_for(win_traversal, "https://dl.rooftop.gg", "windows", "x86_64").is_none());
    }

    #[test]
    fn rejects_mismatched_macos_arch_and_compares_full_semver() {
        let arm_only = r#"
version: 451.0.0
files:
  - url: rooftop-451.0.0-mac-arm64.zip
    sha512: ARM64SHA==
    size: 14200000
"#;
        // Intel Mac must NEVER download an ARM64-only manifest
        assert!(
            parse_update_manifest_for(arm_only, "https://dl.rooftop.gg", "macos", "x86_64")
                .is_none()
        );
        assert!(
            parse_update_manifest_for(arm_only, "https://dl.rooftop.gg", "macos", "aarch64")
                .is_some()
        );
        assert!(parse_semver("449.0.1") > parse_semver("449.0.0"));
        assert!(parse_semver("449.1.0") > parse_semver("449.0.9"));
        assert!(parse_semver("450.0.0") > parse_semver("449.9.9"));
    }

    #[test]
    fn feed_filename_routes_macos_intel_to_dedicated_manifest() {
        assert_eq!(feed_filename_for("macos", "aarch64"), "latest-mac.yml");
        assert_eq!(feed_filename_for("macos", "x86_64"), "latest-mac-x64.yml");
        assert_eq!(feed_filename_for("windows", "x86_64"), "latest.yml");
        assert_eq!(feed_filename_for("linux", "x86_64"), "latest-linux.yml");
        assert_eq!(
            feed_filename(),
            feed_filename_for(std::env::consts::OS, std::env::consts::ARCH)
        );
    }

    #[test]
    fn an_app_opened_during_its_update_leaves_the_place() {
        let wait = Duration::from_millis(400);
        let leaves = |pending, current, at_work: bool, word: bool| {
            leaves_place_within(wait, pending, current, || at_work, || word)
        };
        assert!(leaves(Some("3381.0.0"), "3219.0.0", true, true));
        assert!(!leaves(Some("3381.0.0"), "3381.0.0", true, true));
        assert!(!leaves(None, "3219.0.0", true, true));
        // An installer that never came is waited for, then the failure is told.
        assert!(!leaves(Some("3381.0.0"), "3219.0.0", false, false));
        // One that ended badly left its word: nothing to wait for.
        let start = Instant::now();
        assert!(!leaves(Some("3381.0.0"), "3219.0.0", false, true));
        assert!(start.elapsed() < Duration::from_millis(200));
        // One that is only starting is seen when it signs in.
        let start = Instant::now();
        assert!(leaves_place_within(wait, Some("3381.0.0"), "3219.0.0", || start.elapsed() > Duration::from_millis(150), || false));
    }

    /// The installer closes its name before it opens Rooftop, or that Rooftop would leave at once.
    #[test]
    fn the_windows_installer_frees_the_place_before_it_opens_the_app() {
        let nsi = include_str!("../../../tools/installer.nsi");
        let install = &nsi[nsi.find("Section \"Install\"").unwrap()..nsi.find("Section \"Uninstall\"").unwrap()];
        assert_eq!(install.matches("Local\\gg.rooftop.Rooftop.Installing").count(), 1);
        let opens: Vec<usize> = install.match_indices("Exec '\"$INSTDIR\\Rooftop.exe\"'").map(|(at, _)| at).collect();
        assert_eq!(opens.len(), 3);
        for at in opens {
            assert!(install[at - 160..at].contains("CloseHandle(p R8)"), "still held before {at}");
        }
        let replaced = install.find("Delete \"$INSTDIR\\$R6\"").unwrap();
        assert!(install[replaced - 260..replaced].contains("/F /IM Rooftop.exe"));
    }

    #[test]
    fn windows_installer_stages_binary_atomically_and_renames_locked_exe_aside() {
        let nsi = include_str!("../../../tools/installer.nsi");
        let stage_at = nsi.find("File \"/oname=$R9\" \"${BINARY_PATH}\"").expect("stages binary to sibling file before swap");
        let retry_at = nsi.find("retry_install_exe:").expect("retry label");
        assert!(stage_at < retry_at, "binary must be staged once before the retry loop");
        let retry_block = &nsi[retry_at..nsi.find("Delete \"$INSTDIR\\$R6\"").unwrap()];
        assert!(
            retry_block.contains("Rename \"$INSTDIR\\Rooftop.exe\" \"$INSTDIR\\$R6.$R5\""),
            "retry loop must rename locked Rooftop.exe to a unique backup instead of failing on Delete"
        );
        assert!(
            retry_block.contains("Rename \"$INSTDIR\\$R9\" \"$INSTDIR\\Rooftop.exe\""),
            "retry loop must swap staged binary into place via atomic Rename"
        );
        assert!(
            !retry_block.contains("File \"/oname=Rooftop.exe\""),
            "retry loop must not decompress directly into Rooftop.exe"
        );
    }

    #[cfg(unix)]
    struct MacInstall {
        dir: PathBuf,
        ended_well: bool,
        reason: Option<String>,
        opened: Option<String>,
    }

    /// Runs the helper for real, on files of its own; what only a Mac has is played by small scripts. `apart`:
    /// the app that asked runs from another place than the one it is installed in. `is_moved`: whether the new
    /// app can be put in place; when it cannot, half of it stays there.
    #[cfg(unix)]
    fn mac_install(name: &str, apart: Option<&str>, is_right_file: bool, is_moved: bool) -> MacInstall {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("rooftop-mac-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (bin, stage, app) = (dir.join("bin"), dir.join("stage"), dir.join("Rooftop.app"));
        for d in [&bin, &stage, &app] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(app.join("which"), "old").unwrap();
        let from = apart.map_or(app.clone(), |place| dir.join(place).join("Rooftop.app"));
        std::fs::create_dir_all(&from).unwrap();
        match name {
            "ejected" => std::fs::remove_dir_all(&from).unwrap(),
            "left" => std::fs::rename(&app, dir.join("Rooftop.app.old")).unwrap(),
            _ => {}
        }
        for (tool, does) in [
            ("open", "printf '%s' \"$*\" > \"$DIR/opened\""),
            ("codesign", "exit 0"),
            ("PlistBuddy", "echo 3911.0.0"),
            ("zipinfo", "if [ \"$1\" = -1 ]; then echo Rooftop.app/which; else echo '-rw-r--r-- 1'; fi"),
            // On a Mac it goes to a folder of its own unless told where, and may be refused there.
            ("mktemp", "[ -n \"$2\" ] && exec /usr/bin/mktemp \"$@\"; exit 1"),
            ("ditto", "mkdir \"$3/Rooftop.app\" && printf new > \"$3/Rooftop.app/which\""),
            (
                "mv",
                "case \"$MOVES $1\" in no*.old | yes*) exec /bin/mv \"$@\" ;; esac\n\
                 [ \"$2\" = \"$DIR/Rooftop.app\" ] || exec /bin/mv \"$@\"\n\
                 mkdir \"$2\" && printf half > \"$2/which\"; exit 1",
            ),
        ] {
            let path = bin.join(tool);
            std::fs::write(&path, format!("#!/bin/sh\n{does}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let zip = stage.join("update.zip");
        std::fs::write(&zip, "the update").unwrap();
        let sum = if is_right_file { B64.encode(Sha512::digest(b"the update")) } else { "another".into() };
        let script = MAC_INSTALL_SCRIPT.replace("/usr/libexec/PlistBuddy", "PlistBuddy").replace("/usr/bin/zipinfo", "zipinfo");
        let mut gone = std::process::Command::new("true").spawn().unwrap();
        gone.wait().unwrap();
        let run = std::process::Command::new("/bin/sh")
            .args(["-c", &script, "rooftop-updater", &gone.id().to_string()])
            .args([&zip, &app])
            .args(["3910.0.0", &sum])
            .args([&stage, &dir.join(POST_QUIT_INSTALL_ERR_FILE), &from])
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("DIR", &dir)
            .env("TMPDIR", &dir)
            .env("MOVES", if is_moved { "yes" } else { "no" })
            .status()
            .unwrap();
        assert!(!stage.exists(), "nothing is left of the update");
        MacInstall {
            ended_well: run.success(),
            reason: consume_post_quit_install_error_in(&dir),
            opened: std::fs::read_to_string(dir.join("opened")).ok(),
            dir,
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_mac_update_puts_the_new_app_in_place_and_opens_it() {
        let done = mac_install("whole", Some("image"), true, true);
        assert!(done.ended_well);
        assert_eq!(done.reason, None);
        let app = done.dir.join("Rooftop.app");
        assert_eq!(std::fs::read_to_string(app.join("which")).unwrap(), "new");
        assert_eq!(done.opened, Some(format!("-n {}", app.display())));
        let _ = std::fs::remove_dir_all(&done.dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_mac_update_that_stops_halfway_says_where_and_opens_the_app_again() {
        let done = mac_install("checksum", None, false, true);
        assert!(!done.ended_well);
        assert_eq!(done.reason.as_deref(), Some("mac_checksum"));
        assert_eq!(done.opened, Some(format!("-n {}", done.dir.join("Rooftop.app").display())));
        let _ = std::fs::remove_dir_all(&done.dir);
    }

    /// Opened from a disk image, with another version installed: the one that quit comes back, not the other.
    #[cfg(unix)]
    #[test]
    fn a_mac_update_that_fails_opens_the_app_that_asked_for_it() {
        let done = mac_install("image", Some("image"), false, true);
        assert_eq!(done.opened, Some(format!("-n {}", done.dir.join("image/Rooftop.app").display())));
        let _ = std::fs::remove_dir_all(&done.dir);
    }

    /// The disk image was ejected meanwhile: the installed app opens, rather than none.
    #[cfg(unix)]
    #[test]
    fn a_mac_update_that_fails_opens_the_installed_app_when_the_other_is_gone() {
        let done = mac_install("ejected", Some("image"), false, true);
        assert_eq!(done.opened, Some(format!("-n {}", done.dir.join("Rooftop.app").display())));
        let _ = std::fs::remove_dir_all(&done.dir);
    }

    /// An earlier update stopped with the old app put aside: the next one, failing too, does not erase it.
    #[cfg(unix)]
    #[test]
    fn a_mac_app_left_aside_is_not_erased_by_the_next_update() {
        let done = mac_install("left", None, true, false);
        let app = done.dir.join("Rooftop.app");
        assert_eq!(std::fs::read_to_string(app.join("which")).unwrap(), "old");
        assert_eq!(done.opened, Some(format!("-n {}", app.display())));
        let _ = std::fs::remove_dir_all(&done.dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_mac_app_half_copied_gives_its_place_back_to_the_old_one() {
        let done = mac_install("half", None, true, false);
        assert!(!done.ended_well);
        assert_eq!(done.reason.as_deref(), Some("mac_replace"));
        let app = done.dir.join("Rooftop.app");
        assert_eq!(std::fs::read_to_string(app.join("which")).unwrap(), "old");
        assert!(!app.join("Rooftop.app.old").exists() && !done.dir.join("Rooftop.app.old").exists());
        assert_eq!(done.opened, Some(format!("-n {}", app.display())));
        let _ = std::fs::remove_dir_all(&done.dir);
    }

    /// Opened by hand while Rooftop runs: the app may wait 1.5 s for the server before it goes, then puts its
    /// call away. What the installer ends itself is not left behind as a crash.
    #[test]
    fn the_windows_installer_opened_by_hand_lets_the_app_close() {
        let nsi = include_str!("../../../tools/installer.nsi");
        let by_hand = &nsi[nsi.find("; Manual installer launch").unwrap()..nsi.find("SetOutPath \"$INSTDIR\"").unwrap()];
        let at = |what: &str| by_hand.find(what).unwrap_or_else(|| panic!("no {what}"));
        let (asked, waits, forced) = (at("taskkill.exe\" /IM"), at("Goto look_app_closed"), at("taskkill.exe\" /F /IM"));
        assert!(asked < waits && waits < forced);
        // The answer to the first is not relied on: nothing is skipped because of it.
        assert!(by_hand[asked..forced].lines().filter(|l| l.contains("${If}")).all(|l| l.trim() == "${If} $0 != 0"));
        assert!(by_hand[..forced].trim_end().lines().last().unwrap().starts_with("    nsExec::Exec "), "in every case");
        let number = |after: &str| -> u64 {
            let rest = &by_hand[at(after) + after.len()..];
            rest.split_whitespace().next().unwrap().parse().unwrap()
        };
        assert_eq!(number("IntOp $R5 $R5 + 1\n        Sleep ") * number("${AndIf} $R5 < "), 5_000);
        assert!(nsi.lines().filter(|l| l.contains("nsExec::")).all(|l| l.contains(" /TIMEOUT=5000 ")));

        // Whoever ends the app, installer or uninstaller, forgets its session right after.
        let uninstalls = &nsi[nsi.find("Section \"Uninstall\"").unwrap()..];
        for ends in [by_hand, uninstalls] {
            let forced = ends.find("taskkill.exe\" /F /IM").unwrap();
            assert!(ends.find("!insertmacro ForgetEndedSession").is_some_and(|forgets| forgets > forced));
        }
        // What it looks for in the file is what the app writes there.
        let forgets = &nsi[nsi.find("!macro ForgetEndedSession").unwrap()..nsi.find("!macroend").unwrap()];
        let word = format!("$APPDATA\\rooftop-native\\{}", rooftop_core::crash_guard::SESSION_ALIVE_FILE);
        let deleted = forgets.find(&format!("Delete \"{word}\"")).unwrap();
        let forgiven = |ui_missed: u32| {
            let mut left = serde_json::json!({"version": "3910", "system": "rust-windows-x86_64", "started_at_secs": 1});
            left["ui_missed"] = ui_missed.into();
            let left: rooftop_core::crash_guard::SessionSentinel = serde_json::from_value(left).unwrap();
            let left = serde_json::to_string(&left).unwrap();
            forgets[..deleted]
                .lines()
                .filter_map(|l| l.split_once("If} $2 == '")?.1.strip_suffix('\''))
                .any(|sought| sought.len() == 14 && left.contains(sought))
        };
        assert_eq!([0, 1, 2, 12].map(forgiven), [true, true, false, false], "a frozen app is told");
    }

    #[test]
    fn net_loopback_a_failed_update_names_its_file_and_not_the_folders_of_the_user() {
        use std::io::{Read, Write};
        let dir = tempfile_dir("someone");
        // A folder where the download is written: it cannot be created.
        std::fs::create_dir_all(dir.join("rooftop-700.0.0-windows-setup.exe.part")).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let manifest = UpdateManifest {
            version: "700.0.0".into(),
            major: 700,
            url: format!("http://{}/rooftop-700.0.0-windows-setup.exe", listener.local_addr().unwrap()),
            sha512: "sum".into(),
            size: 5,
        };
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let _ = sock.read(&mut [0u8; 2048]);
            let _ = sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nwhole");
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let gone = dir.join("rooftop-700.0.0-windows-setup.exe");
        let said = [
            rt.block_on(download_and_verify_in(&reqwest::Client::new(), &manifest, &dir, |_| {})).unwrap_err(),
            verify_sha512_base64(&gone, "sum").unwrap_err(),
            verify_sha512_base64(&gone, "").unwrap_err(),
            verify_staged_artifact_before_launch(&gone, "3910.0.0").err().unwrap(),
        ];
        server.join().unwrap();
        for e in said {
            let whole = format!("{e:#}");
            assert!(whole.contains("rooftop-700.0.0-windows-setup.exe") && !whole.contains("someone"), "{whole}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn retryable_status_classification() {
        assert!(is_retryable_http_status(408));
        assert!(is_retryable_http_status(429));
        assert!(is_retryable_http_status(502));
        assert!(is_retryable_http_status(503));
        assert!(!is_retryable_http_status(404));
        assert!(!is_retryable_http_status(403));
    }

    #[test]
    fn consumes_post_quit_install_error_once_and_filters_windows_install_dir() {
        let dir = std::env::temp_dir().join(format!("rooftop-upd-err-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        assert_eq!(consume_post_quit_install_error_in(&dir), None);
        std::fs::write(dir.join(POST_QUIT_INSTALL_ERR_FILE), "\n  nsis_replace_locked  \nsecond\n").unwrap();
        assert_eq!(
            consume_post_quit_install_error_in(&dir).as_deref(),
            Some("nsis_replace_locked")
        );
        assert_eq!(consume_post_quit_install_error_in(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(
            windows_install_dir_from_exe(
                Path::new("C:\\Users\\Ada\\AppData\\Local\\Programs\\Rooftop\\Rooftop.exe"),
                true,
            ),
            Some(PathBuf::from("C:\\Users\\Ada\\AppData\\Local\\Programs\\Rooftop"))
        );
        assert_eq!(
            windows_install_dir_from_exe(Path::new("D:\\Apps\\Rooftop\\Rooftop.exe"), true),
            Some(PathBuf::from("D:\\Apps\\Rooftop"))
        );
        // Copied Rooftop.exe on Desktop/Downloads without `Uninstall Rooftop.exe` must NEVER override $INSTDIR.
        assert_eq!(
            windows_install_dir_from_exe(Path::new("C:\\Users\\Ada\\Downloads\\Rooftop.exe"), false),
            None
        );
        assert_eq!(
            windows_install_dir_from_exe(Path::new("C:\\Users\\Ada\\AppData\\Local\\Temp\\Rooftop.exe"), true),
            None
        );
        assert_eq!(
            windows_install_dir_from_exe(Path::new("C:\\code\\rooftop\\target\\release\\Rooftop.exe"), true),
            None
        );
        assert_eq!(
            windows_install_dir_from_exe(
                Path::new("C:\\Users\\Ada\\AppData\\Local\\Programs\\Rooftop\\rooftop-native.exe"),
                true,
            ),
            None
        );
    }

    /// A server that cuts every answer after `cut` bytes, and says what each request asked for.
    fn download_cut(payload: &[u8], cut: usize, knows_ranges: bool, already: Option<&[u8]>) -> (Result<Vec<u8>>, Vec<usize>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
            let (log, body) = (asked.clone(), payload.to_vec());
            let server = tokio::spawn(async move {
                while let Ok((mut sock, _)) = listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                    let from = head
                        .lines()
                        .find_map(|l| l.strip_prefix("range: bytes=")?.trim_end_matches('-').parse::<usize>().ok())
                        .unwrap_or(0);
                    log.lock().unwrap().push(from);
                    let start = if knows_ranges { from } else { 0 };
                    let left = &body[start..];
                    let answer = if start > 0 {
                        format!("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{}/{}\r\n", body.len() - 1, body.len())
                    } else {
                        "HTTP/1.1 200 OK\r\n".to_string()
                    };
                    let _ = sock
                        .write_all(format!("{answer}Content-Length: {}\r\nConnection: close\r\n\r\n", left.len()).as_bytes())
                        .await;
                    let _ = sock.write_all(&left[..left.len().min(cut)]).await;
                    let _ = sock.shutdown().await;
                }
            });
            let dir = tempfile_dir("resume");
            let manifest = UpdateManifest {
                version: "700.0.0".into(),
                major: 700,
                url: format!("http://{addr}/rooftop-700.0.0-windows-setup.exe"),
                sha512: B64.encode(Sha512::digest(payload)),
                size: payload.len() as u64,
            };
            if let Some(already) = already {
                std::fs::write(dir.join("rooftop-700.0.0-windows-setup.exe.part"), already).unwrap();
            }
            let got = download_and_verify_in(&reqwest::Client::new(), &manifest, &dir, |_| {}).await;
            let got = got.map(|path| std::fs::read(path).unwrap());
            server.abort();
            let _ = std::fs::remove_dir_all(&dir);
            let asked = asked.lock().unwrap().clone();
            (got, asked)
        })
    }

    fn tempfile_dir(name: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("rooftop-updater-{name}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn long_payload() -> Vec<u8> {
        (0..1_500_000u32).map(|i| (i % 251) as u8).collect()
    }

    #[test]
    fn net_loopback_a_cut_download_goes_on_from_where_it_was() {
        // Cut five times, more than the tries allowed in vain: each brings the file further.
        let payload = long_payload();
        let (got, asked) = download_cut(&payload, 300_000, true, None);
        assert_eq!(got.unwrap(), payload);
        assert_eq!(asked, [0, 300_000, 600_000, 900_000, 1_200_000]);
    }

    #[test]
    fn net_loopback_a_download_left_by_an_earlier_run_goes_on_too() {
        let payload = long_payload();
        let (got, asked) = download_cut(&payload, usize::MAX, true, Some(&payload[..400_000]));
        assert_eq!(got.unwrap(), payload);
        assert_eq!(asked, [400_000]);
    }

    #[test]
    fn net_loopback_a_wrong_beginning_is_thrown_away() {
        let payload = long_payload();
        let (got, asked) = download_cut(&payload, usize::MAX, true, Some(&[7u8; 400_000]));
        assert_eq!(got.unwrap(), payload);
        assert_eq!(asked, [400_000, 0]);
    }

    #[test]
    fn net_loopback_a_server_without_ranges_sends_the_whole_file() {
        let payload = long_payload();
        let (got, asked) = download_cut(&payload, usize::MAX, false, Some(&payload[..400_000]));
        assert_eq!(got.unwrap(), payload);
        assert_eq!(asked, [400_000]);
    }

    #[test]
    fn net_loopback_a_download_that_never_moves_stops() {
        let (got, asked) = download_cut(&long_payload(), 0, true, None);
        let whole = format!("{:#}", got.unwrap_err());
        assert!(whole.starts_with("read download chunk: "), "{whole}");
        assert!(crate::ws::is_transient_network_error(&whole), "says why it was cut: {whole}");
        assert_eq!(asked, [0, 0, 0]);
    }

    #[test]
    fn net_loopback_download_and_verify_retries_transient_503_and_overrides_short_client_timeout() {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let payload = b"rooftop-windows-installer-test-payload-623".to_vec();
            let sha = B64.encode(Sha512::digest(&payload));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let hits = Arc::new(AtomicUsize::new(0));
            let hits_srv = hits.clone();
            let payload_srv = payload.clone();

            let server = tokio::spawn(async move {
                for _ in 0..2 {
                    let Ok((mut sock, _)) = listener.accept().await else {
                        break;
                    };
                    let mut req_buf = [0u8; 512];
                    let _ = sock.read(&mut req_buf).await;
                    let n = hits_srv.fetch_add(1, Ordering::SeqCst);
                    if n == 0 {
                        let _ = sock
                            .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .await;
                    } else {
                        // Deliberately wait 250ms so a 100ms default client timeout would fail
                        // unless download_and_verify overrides the per-request timeout.
                        tokio::time::sleep(Duration::from_millis(250)).await;
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            payload_srv.len()
                        );
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.write_all(&payload_srv).await;
                    }
                    let _ = sock.shutdown().await;
                }
            });

            // Deliberately construct a client with a tiny 100ms timeout to verify request override.
            let short_client = reqwest::Client::builder()
                .timeout(Duration::from_millis(100))
                .build()
                .unwrap();
            let uniq = format!("rooftop-test-retry-{}.exe", std::process::id());
            let manifest = UpdateManifest {
                version: "623.0.0".into(),
                major: 623,
                url: format!("http://{addr}/{uniq}"),
                sha512: sha,
                size: payload.len() as u64,
            };
            let temp_dir = std::env::temp_dir().join(format!(
                "rooftop-updater-test-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0)
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let stale_path = temp_dir.join("rooftop-old-stale.AppImage");
            std::fs::write(&stale_path, b"stale").unwrap();

            let mut saw_100 = false;
            let path = download_and_verify_in(&short_client, &manifest, &temp_dir, |pct| {
                if pct == 100 {
                    saw_100 = true;
                }
            })
            .await
            .expect("retryable 503 + slow body must succeed");
            assert_eq!(hits.load(Ordering::SeqCst), 2);
            assert!(saw_100);
            assert_eq!(std::fs::read(&path).unwrap(), payload);
            assert!(!stale_path.exists(), "stale artifact in target dir should be pruned");
            let _ = std::fs::remove_dir_all(&temp_dir);
            let _ = server.await;
        });
    }

    fn feed_of(major: u32, payload: &[u8]) -> String {
        let sha = B64.encode(Sha512::digest(payload));
        let files: String = ["linux-x86_64.AppImage", "windows-setup.exe", "mac-arm64.zip", "mac-x64.zip"]
            .iter()
            .map(|end| format!("  - url: rooftop-{major}-{end}\n    sha512: {sha}\n    size: {}\n", payload.len()))
            .collect();
        format!("version: {major}.0.0\nfiles:\n{files}")
    }

    /// Asks for 9001, whose file answers `status`, on a server whose feed says `feed` and whose 9002 file holds `file`.
    /// Returns the outcome, the paths asked for in order, the progress told and the files left on disk.
    #[allow(clippy::type_complexity)]
    fn download_gone_9001(
        status: u16,
        feed: Option<String>,
        file: Option<&'static [u8]>,
    ) -> (Result<(String, Vec<u8>)>, Vec<String>, Vec<(String, u8)>, Vec<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        static DIRS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
            let asked_srv = asked.clone();
            let server = tokio::spawn(async move {
                while let Ok((mut sock, _)) = listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.split(' ').nth(1).unwrap_or("").split('?').next().unwrap_or("").to_string();
                    let (code, body) = if path.starts_with("/latest") {
                        feed.clone().map_or((404, Vec::new()), |f| (200, f.into_bytes()))
                    } else if path.contains("9001") {
                        (status, Vec::new())
                    } else {
                        file.map_or((status, Vec::new()), |f| (200, f.to_vec()))
                    };
                    asked_srv.lock().unwrap().push(path);
                    let head = format!("HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = sock.write_all(head.as_bytes()).await;
                    let _ = sock.write_all(&body).await;
                    let _ = sock.shutdown().await;
                }
            });
            let dir = std::env::temp_dir().join(format!(
                "rooftop-updater-gone-{}-{}",
                std::process::id(),
                DIRS.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            let old = parse_update_manifest(&feed_of(9001, b"old"), &base).unwrap();
            let mut told = Vec::new();
            let res = download_current_in(&reqwest::Client::new(), &base, &old, &dir, |version, pct| {
                told.push((version.to_string(), pct));
            })
            .await
            .map(|(version, path)| (version, std::fs::read(path).unwrap()));
            server.abort();
            let left = std::fs::read_dir(&dir)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            let _ = std::fs::remove_dir_all(&dir);
            let asked = asked.lock().unwrap().clone();
            (res, asked, told, left)
        })
    }

    #[test]
    fn net_loopback_a_gone_file_gives_way_to_the_release_the_feed_says_now() {
        for status in [403, 404, 410] {
            let (res, asked, told, _) = download_gone_9001(status, Some(feed_of(9002, b"new")), Some(b"new"));
            assert_eq!(res.unwrap(), ("9002.0.0".to_string(), b"new".to_vec()), "HTTP {status}");
            assert_eq!(asked.len(), 3, "{asked:?}");
            assert!(asked[0].contains("9001") && asked[1].starts_with("/latest") && asked[2].contains("9002"));
            assert!(told.iter().all(|(version, _)| version == "9002.0.0"), "{told:?}");
        }
    }

    #[test]
    fn net_loopback_a_gone_file_still_announced_is_left_to_the_next_check() {
        // The same release, or a feed that does not answer: one more read, no other download.
        for feed in [Some(feed_of(9001, b"old")), None] {
            let (res, asked, _, left) = download_gone_9001(403, feed, Some(b"new"));
            let err = res.unwrap_err();
            assert!(err.is::<UpdateFileGone>());
            assert_eq!(err.to_string(), "download failed: HTTP 403 Forbidden");
            assert_eq!(asked.len(), 2, "{asked:?}");
            assert!(left.is_empty(), "{left:?}");
        }
        // The second file is gone too: the feed is not read a third time.
        let (res, asked, _, _) = download_gone_9001(403, Some(feed_of(9002, b"new")), None);
        assert!(res.unwrap_err().is::<UpdateFileGone>());
        assert_eq!(asked.len(), 3, "{asked:?}");
    }

    #[test]
    fn net_loopback_a_gone_file_never_brings_an_older_release() {
        let (res, asked, _, left) = download_gone_9001(403, Some(feed_of(9000, b"older")), Some(b"older"));
        assert!(res.unwrap_err().is::<UpdateFileGone>());
        assert_eq!(asked.len(), 2, "{asked:?}");
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn a_gone_file_replaced_under_the_same_version_is_taken() {
        let gone = parse_update_manifest(&feed_of(9001, b"old"), "https://dl.rooftop.gg").unwrap();
        assert!(!replaces_gone(&gone, &gone.clone()));
        assert!(replaces_gone(&gone, &UpdateManifest { url: format!("{}-2", gone.url), ..gone.clone() }));
        assert!(replaces_gone(&gone, &UpdateManifest { sha512: "NEW==".into(), ..gone.clone() }));
    }

    #[test]
    fn net_loopback_the_second_file_is_checked_too() {
        // Slow: a wrong SHA-512 is downloaded again up to three times, as for a first file.
        let (res, _, _, left) = download_gone_9001(403, Some(feed_of(9002, b"new")), Some(b"tampered"));
        assert!(res.unwrap_err().to_string().contains("SHA-512"));
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn windows_installer_spawn_retries_transient_av_locks_and_stops_on_fatal() {
        let mut sleeps = Vec::new();
        let mut tries = 0usize;
        let ok = spawn_windows_installer_with_retry(
            || {
                tries += 1;
                match tries {
                    1 => Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "access denied")),
                    2 => Err(std::io::Error::from_raw_os_error(32)),
                    _ => Ok(42u32),
                }
            },
            |d| sleeps.push(d),
        );
        assert_eq!(ok.unwrap(), 42);
        assert_eq!(tries, 3);
        assert_eq!(sleeps, vec![Duration::from_millis(250), Duration::from_millis(500)]);

        let mut fatal_sleeps = Vec::new();
        let mut fatal_tries = 0usize;
        let err = spawn_windows_installer_with_retry::<(), _, _>(
            || {
                fatal_tries += 1;
                Err(std::io::Error::new(std::io::ErrorKind::NotFound, "missing"))
            },
            |d| fatal_sleeps.push(d),
        )
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
        assert_eq!(fatal_tries, 1);
        assert!(fatal_sleeps.is_empty());

        let mut exhaust_tries = 0usize;
        let exhaust = spawn_windows_installer_with_retry::<(), _, _>(
            || {
                exhaust_tries += 1;
                Err(std::io::Error::from_raw_os_error(5))
            },
            |_| {},
        );
        assert!(exhaust.is_err());
        assert_eq!(exhaust_tries, WINDOWS_SPAWN_RETRY_ATTEMPTS);
    }

    #[test]
    fn finalize_retry_budget_covers_windows_defender_scan() {
        let total: Duration = (0..FINALIZE_RETRY_ATTEMPTS - 1)
            .map(finalize_retry_delay)
            .sum();
        assert_eq!(total, Duration::from_millis(9_500));
        assert_eq!(finalize_retry_delay(0), Duration::from_millis(250));
        assert_eq!(finalize_retry_delay(10), Duration::from_millis(1_000));
    }

    #[test]
    fn cache_busted_url_appends_at_parameter() {
        let plain = cache_busted_url("https://dl.rooftop.gg/latest.yml");
        assert!(plain.starts_with("https://dl.rooftop.gg/latest.yml?at="));
        let with_q = cache_busted_url("https://dl.rooftop.gg/latest.yml?foo=1");
        assert!(with_q.starts_with("https://dl.rooftop.gg/latest.yml?foo=1&at="));
    }

    #[test]
    fn counts_and_packs_multiple_releases_deduplicated_newest_first() {
        let remote = vec![
            RemoteReleaseNote {
                version: "1420".into(),
                date: "2026-12-17".into(),
                ..Default::default()
            },
            RemoteReleaseNote {
                version: "1418".into(),
                date: "2026-12-17".into(),
                ..Default::default()
            },
            RemoteReleaseNote {
                version: "1418.0.0".into(),
                date: "2026-12-17".into(),
                ..Default::default()
            },
            RemoteReleaseNote {
                version: "1415".into(),
                date: "2026-12-16".into(),
                ..Default::default()
            },
        ];
        assert_eq!(count_releases_between(&remote, 1415, 1420), 2);
        assert_eq!(count_releases_between(&remote, 1420, 1420), 0);

        let entries = vec![
            ReleaseSummaryEntry {
                version: 1416,
                new_items: vec!["Shared feature".into(), "Older feature".into()],
                better_items: vec!["Faster boot".into()],
                fixed_items: vec![],
            },
            ReleaseSummaryEntry {
                version: 1420,
                new_items: vec!["Newest feature".into(), "Shared feature".into()],
                better_items: vec![],
                fixed_items: vec!["Fixed crash".into()],
            },
            ReleaseSummaryEntry {
                version: 1415,
                new_items: vec!["Already seen".into()],
                better_items: vec![],
                fixed_items: vec![],
            },
        ];
        // Fresh install (from == 0) never emits a packed card.
        assert!(build_packed_summary(&entries, 0, 1420).is_none());
        // Single-step update (1416 -> 1420 has only 1 release) does not emit a packed card.
        assert!(build_packed_summary(&entries, 1416, 1420).is_none());
        // Multi-step jump packs newest-first and deduplicates.
        let packed = build_packed_summary(&entries, 1415, 1420).expect("packed summary");
        assert_eq!(packed.from, 1415);
        assert_eq!(packed.to, 1420);
        assert_eq!(packed.release_count, 2);
        assert_eq!(
            packed.new_items,
            vec!["Newest feature", "Shared feature", "Older feature"]
        );
        assert_eq!(packed.better_items, vec!["Faster boot"]);
        assert_eq!(packed.fixed_items, vec!["Fixed crash"]);
    }

    #[test]
    fn net_loopback_check_manifest_sends_no_cache_and_enforces_timeout() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                // Request 1: return a valid manifest after inspecting headers & query string.
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                assert!(req.contains("?at="), "expected cache-buster in request: {req}");
                assert!(req.contains("cache-control: no-cache"), "expected no-cache header: {req}");
                let yaml = "version: 9999.0.0\nfiles:\n  - url: rooftop-9999.0.0.AppImage\n    sha512: ABC==\n    size: 10\n  - url: rooftop-9999.0.0-windows-setup.exe\n    sha512: ABC==\n    size: 10\n  - url: rooftop-9999.0.0-mac-arm64.zip\n    sha512: ABC==\n    size: 10\n  - url: rooftop-9999.0.0-mac-x64.zip\n    sha512: ABC==\n    size: 10\n";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/yaml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{yaml}",
                    yaml.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;

                // Request 2: stall past the tight timeout.
                let (mut slow, _) = listener.accept().await.unwrap();
                let _ = slow.read(&mut buf).await;
                tokio::time::sleep(Duration::from_millis(1200)).await;
                let _ = slow.shutdown().await;
            });

            let client = reqwest::Client::new();
            let base = format!("http://{addr}");
            let m = check_manifest_with_timeout(&client, &base, Duration::from_secs(2))
                .await
                .expect("fresh manifest");
            assert_eq!(m.major, 9999);

            let err = check_manifest_with_timeout(&client, &base, Duration::from_millis(120))
                .await
                .expect_err("slow feed must time out");
            assert!(err.to_string().contains("timed out"));

            let _ = server.await;
        });
    }

    #[test]
    fn net_loopback_check_manifest_retries_once_on_transient_transport_reset() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                // Attempt 1: abruptly drop connection without writing a response.
                let (mut sock1, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = sock1.read(&mut buf).await;
                drop(sock1);

                // Attempt 2: verify fresh Connection: close retry and return valid manifest.
                let (mut sock2, _) = listener.accept().await.unwrap();
                let n = sock2.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                assert!(req.contains("connection: close"), "retry should force fresh socket: {req}");
                let yaml = "version: 9998.0.0\nfiles:\n  - url: rooftop-9998.0.0.AppImage\n    sha512: ABC==\n    size: 10\n  - url: rooftop-9998.0.0-windows-setup.exe\n    sha512: ABC==\n    size: 10\n  - url: rooftop-9998.0.0-mac-arm64.zip\n    sha512: ABC==\n    size: 10\n  - url: rooftop-9998.0.0-mac-x64.zip\n    sha512: ABC==\n    size: 10\n";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/yaml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{yaml}",
                    yaml.len()
                );
                let _ = sock2.write_all(resp.as_bytes()).await;
                let _ = sock2.shutdown().await;
            });

            let client = reqwest::Client::new();
            let base = format!("http://{addr}");
            let m = check_manifest_with_timeout(&client, &base, Duration::from_secs(3))
                .await
                .expect("retry after transport reset must succeed");
            assert_eq!(m.major, 9998);
            let _ = server.await;
        });
    }

    #[test]
    fn install_reverification_blocks_unregistered_toctou_and_downgrades() {
        let dir = std::env::temp_dir().join(format!("rooftop-upd-sec-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let artifact = dir.join("rooftop-9999.0.0.AppImage");
        let clean = b"clean update payload";
        std::fs::write(&artifact, clean).unwrap();

        // 1. Unregistered artifact on disk must be refused.
        assert!(verify_staged_artifact_before_launch(&artifact, "3514.0.0").is_err());

        // 2. Downgrade / same-version artifact must be refused.
        let sha = B64.encode(Sha512::digest(clean));
        record_verified_artifact(&artifact, "3514.0.0", &sha);
        assert!(verify_staged_artifact_before_launch(&artifact, "3514.0.0").is_err());

        // 3. Valid newer artifact passes before tampering, fails immediately after TOCTOU disk modification.
        record_verified_artifact(&artifact, "9999.0.0", &sha);
        assert!(verify_staged_artifact_before_launch(&artifact, "3514.0.0").is_ok());
        std::fs::write(&artifact, b"tampered payload!!!").unwrap();
        assert!(verify_staged_artifact_before_launch(&artifact, "3514.0.0").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn install_and_relaunch_enforces_real_current_version_anti_rollback() {
        let dir = std::env::temp_dir().join(format!("rooftop-upd-ver-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let artifact = dir.join("rooftop-1000.0.0.AppImage");
        let clean = b"older signed binary";
        std::fs::write(&artifact, clean).unwrap();
        let sha = B64.encode(Sha512::digest(clean));
        record_verified_artifact(&artifact, "1000.0.0", &sha);

        // Must refuse downgrade from 3514.0.0 -> 1000.0.0 (previously bypassed when crate version 0.1.0 was used).
        let err = install_and_relaunch(&artifact, "3514.0.0").expect_err("downgrade must be rejected");
        assert!(err.to_string().contains("downgrade"), "unexpected error: {err}");
        assert!(install_and_relaunch(&artifact, "0.0.0").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn in_process_targz_extractor_accepts_only_clean_single_binary() {
        use flate2::{Compression, write::GzEncoder};
        use std::io::Write;

        fn build_targz(entries: &[(&str, u8, &[u8])]) -> Vec<u8> {
            let mut tar_bytes = Vec::new();
            for &(name, typeflag, data) in entries {
                let mut hdr = [0u8; 512];
                hdr[..name.len()].copy_from_slice(name.as_bytes());
                hdr[100..107].copy_from_slice(b"0000755");
                hdr[108..115].copy_from_slice(b"0000000");
                hdr[116..123].copy_from_slice(b"0000000");
                let size_oct = format!("{:011o}", data.len());
                hdr[124..135].copy_from_slice(size_oct.as_bytes());
                hdr[136..147].copy_from_slice(b"00000000000");
                hdr[148..156].fill(b' ');
                hdr[156] = typeflag;
                hdr[257..263].copy_from_slice(b"ustar\0");
                hdr[263..265].copy_from_slice(b"00");
                let cksum: u32 = hdr.iter().map(|&b| b as u32).sum();
                let cksum_str = format!("{cksum:06o}\0 ");
                hdr[148..156].copy_from_slice(cksum_str.as_bytes());
                tar_bytes.extend_from_slice(&hdr);
                tar_bytes.extend_from_slice(data);
                let rem = data.len() % 512;
                if rem != 0 {
                    tar_bytes.resize(tar_bytes.len() + (512 - rem), 0);
                }
            }
            tar_bytes.resize(tar_bytes.len() + 1024, 0);
            let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
            gz.write_all(&tar_bytes).unwrap();
            gz.finish().unwrap()
        }

        let dir = std::env::temp_dir().join(format!("rooftop-upd-tar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("update.tar.gz");
        let out = dir.join("rooftop-native");

        // 1. Clean archive matching dist-linux.sh layout (`rooftop-native` + `licenses/*`) extracts cleanly.
        let good = build_targz(&[
            ("./rooftop-native", b'0', b"ELF_BINARY_BYTES"),
            ("licenses/", b'5', b""),
            ("licenses/LICENSE", b'0', b"Apache-2.0"),
            ("licenses/NOTICE", b'0', b"Solar Beam SAS"),
        ]);
        std::fs::write(&archive, &good).unwrap();
        let good_sha = B64.encode(Sha512::digest(&good));
        extract_single_binary_from_targz(&archive, &good_sha, &out).expect("clean archive");
        assert_eq!(std::fs::read(&out).unwrap(), b"ELF_BINARY_BYTES");

        // 2. Wrong SHA-512 fails and removes partial output.
        assert!(extract_single_binary_from_targz(&archive, "wrongsha==", &out).is_err());
        assert!(!out.exists());

        // 3. Traversal, absolute path, symlink, hardlink, and extra unexpected files all fail closed.
        for bad_entries in [
            vec![("../evil", b'0', b"x".as_slice())],
            vec![("/etc/cron.d/pwn", b'0', b"x".as_slice())],
            vec![("rooftop-native", b'2', b"".as_slice())],
            vec![("rooftop-native", b'1', b"".as_slice())],
            vec![
                ("rooftop-native", b'0', b"ok".as_slice()),
                ("extra file.sh", b'0', b"evil".as_slice()),
            ],
        ] {
            let bad = build_targz(&bad_entries);
            std::fs::write(&archive, &bad).unwrap();
            let bad_sha = B64.encode(Sha512::digest(&bad));
            assert!(
                extract_single_binary_from_targz(&archive, &bad_sha, &out).is_err(),
                "must reject archive {:?}",
                bad_entries.iter().map(|e| (e.0, e.1)).collect::<Vec<_>>()
            );
            assert!(!out.exists());
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn macos_zip_guard_rejects_symlinks_traversal_and_mismatch() {
        fn build_zip(entries: &[(&str, &str, u16, &[u8])]) -> Vec<u8> {
            let mut buf = Vec::new();
            let mut cd = Vec::new();
            for &(lfh_name, cd_name, unix_mode, data) in entries {
                let offset = buf.len() as u32;
                // Local file header (stored, method 0)
                buf.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
                buf.extend_from_slice(&20u16.to_le_bytes()); // version needed
                buf.extend_from_slice(&0u16.to_le_bytes()); // flags
                buf.extend_from_slice(&0u16.to_le_bytes()); // method = store
                buf.extend_from_slice(&0u16.to_le_bytes()); // mod time
                buf.extend_from_slice(&0u16.to_le_bytes()); // mod date
                buf.extend_from_slice(&0u32.to_le_bytes()); // crc32
                buf.extend_from_slice(&(data.len() as u32).to_le_bytes());
                buf.extend_from_slice(&(data.len() as u32).to_le_bytes());
                buf.extend_from_slice(&(lfh_name.len() as u16).to_le_bytes());
                buf.extend_from_slice(&0u16.to_le_bytes()); // extra len
                buf.extend_from_slice(lfh_name.as_bytes());
                buf.extend_from_slice(data);

                // Central directory header (Unix host OS = 3)
                cd.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
                cd.extend_from_slice(&((3u16 << 8) | 20u16).to_le_bytes()); // version made by (Unix)
                cd.extend_from_slice(&20u16.to_le_bytes()); // version needed
                cd.extend_from_slice(&0u16.to_le_bytes()); // flags
                cd.extend_from_slice(&0u16.to_le_bytes()); // method
                cd.extend_from_slice(&0u16.to_le_bytes()); // time
                cd.extend_from_slice(&0u16.to_le_bytes()); // date
                cd.extend_from_slice(&0u32.to_le_bytes()); // crc
                cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
                cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
                cd.extend_from_slice(&(cd_name.len() as u16).to_le_bytes());
                cd.extend_from_slice(&0u16.to_le_bytes()); // extra len
                cd.extend_from_slice(&0u16.to_le_bytes()); // comment len
                cd.extend_from_slice(&0u16.to_le_bytes()); // disk start
                cd.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
                cd.extend_from_slice(&((unix_mode as u32) << 16).to_le_bytes()); // external attrs
                cd.extend_from_slice(&offset.to_le_bytes());
                cd.extend_from_slice(cd_name.as_bytes());
            }
            let cd_off = buf.len() as u32;
            let cd_len = cd.len() as u32;
            buf.extend_from_slice(&cd);
            // EOCD
            buf.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
            buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
            buf.extend_from_slice(&cd_len.to_le_bytes());
            buf.extend_from_slice(&cd_off.to_le_bytes());
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf
        }

        let dir = std::env::temp_dir().join(format!("rooftop-upd-maczip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("update.zip");

        // 1. Clean Rooftop.app bundle passes with matching SHA-512.
        let clean = build_zip(&[
            ("Rooftop.app/", "Rooftop.app/", 0o040755, b""),
            ("Rooftop.app/Contents/MacOS/Rooftop", "Rooftop.app/Contents/MacOS/Rooftop", 0o100755, b"macho"),
        ]);
        std::fs::write(&zip_path, &clean).unwrap();
        let clean_sha = B64.encode(Sha512::digest(&clean));
        assert!(verify_macos_zip_safe(&zip_path, &clean_sha).is_ok());
        assert!(verify_macos_zip_safe(&zip_path, "wrongsha==").is_err());

        // 2. Symlink entry inside Rooftop.app/ MUST be rejected (prevents ditto write-through before codesign).
        let symlink_zip = build_zip(&[
            ("Rooftop.app/escape", "Rooftop.app/escape", 0o120777, b"/Users/victim/Library/LaunchAgents"),
            ("Rooftop.app/escape/pwn.plist", "Rooftop.app/escape/pwn.plist", 0o100644, b"evil"),
        ]);
        std::fs::write(&zip_path, &symlink_zip).unwrap();
        assert!(verify_macos_zip_safe(&zip_path, &B64.encode(Sha512::digest(&symlink_zip))).is_err());

        // 3. Traversal, outside-app entry, and CD/LFH filename mismatch MUST all be rejected.
        for bad in [
            build_zip(&[("Rooftop.app/../evil", "Rooftop.app/../evil", 0o100644, b"x")]),
            build_zip(&[("Other.app/Contents/Info.plist", "Other.app/Contents/Info.plist", 0o100644, b"x")]),
            build_zip(&[("../evil", "Rooftop.app/Contents/Info.plist", 0o100644, b"x")]),
        ] {
            std::fs::write(&zip_path, &bad).unwrap();
            assert!(verify_macos_zip_safe(&zip_path, &B64.encode(Sha512::digest(&bad))).is_err());
        }

        // 4. Hidden unreferenced Local File Header prepended before a valid entry MUST be rejected.
        let mut hidden_prefix = Vec::new();
        hidden_prefix.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
        hidden_prefix.extend_from_slice(&[0u8; 26]);
        let polyglot = clean.clone();
        // Shift cd_offset and local_off by hidden_prefix.len() would leave a gap at 0; here just test non-zero local_off:
        let eocd_pos = polyglot.len() - 22;
        let orig_cd_off = u32::from_le_bytes(polyglot[eocd_pos + 16..eocd_pos + 20].try_into().unwrap());
        let shift = hidden_prefix.len() as u32;
        // Rewrite local_off in the first CD entry and cd_off in EOCD after prepending hidden_prefix
        let mut shifted = hidden_prefix;
        shifted.extend_from_slice(&polyglot);
        let new_cd_off = orig_cd_off + shift;
        let new_eocd = shifted.len() - 22;
        shifted[new_eocd + 16..new_eocd + 20].copy_from_slice(&new_cd_off.to_le_bytes());
        // Patch both CD entries' local_off
        let mut p = new_cd_off as usize;
        while p < new_eocd {
            let nl = u16::from_le_bytes(shifted[p + 28..p + 30].try_into().unwrap()) as usize;
            let el = u16::from_le_bytes(shifted[p + 30..p + 32].try_into().unwrap()) as usize;
            let cl = u16::from_le_bytes(shifted[p + 32..p + 34].try_into().unwrap()) as usize;
            let lo = u32::from_le_bytes(shifted[p + 42..p + 46].try_into().unwrap()) + shift;
            shifted[p + 42..p + 46].copy_from_slice(&lo.to_le_bytes());
            p += 46 + nl + el + cl;
        }
        std::fs::write(&zip_path, &shifted).unwrap();
        assert!(verify_macos_zip_safe(&zip_path, &B64.encode(Sha512::digest(&shifted))).is_err());

        // 5. On real macOS, verify an actual `ditto -c -k --keepParent` bundle passes and one with a symlink fails.
        #[cfg(target_os = "macos")]
        {
            let app = dir.join("Rooftop.app");
            std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
            std::fs::create_dir_all(app.join("Contents/Resources")).unwrap();
            std::fs::write(app.join("Contents/Info.plist"), b"<plist><dict/></plist>").unwrap();
            std::fs::write(app.join("Contents/MacOS/Rooftop"), b"real-ditto-payload".repeat(32)).unwrap();
            std::fs::write(app.join("Contents/Resources/LICENSE"), b"Apache-2.0").unwrap();
            let ditto_clean = dir.join("ditto-clean.zip");
            let status = std::process::Command::new("/usr/bin/ditto")
                .args(["-c", "-k", "--keepParent"])
                .arg(&app)
                .arg(&ditto_clean)
                .status()
                .unwrap();
            assert!(status.success());
            let clean_bytes = std::fs::read(&ditto_clean).unwrap();
            assert!(
                verify_macos_zip_safe(&ditto_clean, &B64.encode(Sha512::digest(&clean_bytes))).is_ok(),
                "real ditto -c -k --keepParent archive must pass verify_macos_zip_safe"
            );

            std::os::unix::fs::symlink("/tmp", app.join("escape")).unwrap();
            let ditto_sym = dir.join("ditto-sym.zip");
            let status2 = std::process::Command::new("/usr/bin/ditto")
                .args(["-c", "-k", "--keepParent"])
                .arg(&app)
                .arg(&ditto_sym)
                .status()
                .unwrap();
            assert!(status2.success());
            let sym_bytes = std::fs::read(&ditto_sym).unwrap();
            assert!(
                verify_macos_zip_safe(&ditto_sym, &B64.encode(Sha512::digest(&sym_bytes))).is_err(),
                "real ditto archive containing symlink must be rejected"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn copy_verified_regular_file_enforces_sha_and_rejects_symlinks() {
        let dir = std::env::temp_dir().join(format!("rooftop-upd-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("Rooftop.AppImage");
        let dst = dir.join("Rooftop.AppImage.new");
        let data = b"verified-appimage-bytes";
        std::fs::write(&src, data).unwrap();
        let sha = B64.encode(Sha512::digest(data));

        // 1. Matching SHA-512 succeeds and writes exact bytes.
        copy_verified_regular_file(&src, &sha, &dst).expect("clean verified copy");
        assert_eq!(std::fs::read(&dst).unwrap(), data);

        // 2. Wrong SHA-512 fails and removes partial/stale destination.
        assert!(copy_verified_regular_file(&src, "wrongsha==", &dst).is_err());
        assert!(!dst.exists());

        // 3. Symlink source must be refused on Unix.
        #[cfg(unix)]
        {
            let link = dir.join("link.AppImage");
            std::os::unix::fs::symlink(&src, &link).unwrap();
            assert!(copy_verified_regular_file(&link, &sha, &dst).is_err());
            assert!(!dst.exists());
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn net_loopback_check_manifest_rejects_cross_origin_redirect() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                for _ in 0..2 {
                    let Ok((mut sock, _)) = listener.accept().await else { break };
                    let mut buf = [0u8; 1024];
                    let _ = sock.read(&mut buf).await;
                    let resp = "HTTP/1.1 302 Found\r\nLocation: https://evil.example/latest-linux.yml\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = sock.write_all(resp.as_bytes()).await;
                    let _ = sock.shutdown().await;
                }
            });

            let client = reqwest::Client::new();
            let base = format!("http://{addr}");
            let err = check_manifest_with_timeout(&client, &base, Duration::from_secs(3))
                .await
                .expect_err("cross-origin redirect must be rejected");
            let msg = format!("{err:#}").to_ascii_lowercase();
            assert!(
                msg.contains("redirect") || msg.contains("pinned"),
                "error must prove redirect policy blocked cross-origin hop, got: {msg}"
            );
            server.abort();
        });
    }
}
