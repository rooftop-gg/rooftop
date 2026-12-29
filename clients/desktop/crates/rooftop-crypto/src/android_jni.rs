//! Zero-dependency JNI C-ABI bridge exposing a call's encryption (`voice_call`) and the messaging engine directly to
//! the 100% native Kotlin Android app (`gg.rooftop.Rooftop.core.crypto`).
//!
//! Uses only the immutable JNI 1.1 function table slots (`NewStringUTF` = 167,
//! `GetStringUTFChars` = 169, `ReleaseStringUTFChars` = 170) verified against Android NDK 27 `jni.h`,
//! keeping `Cargo.lock` completely unchanged across desktop/web builds.

#![allow(non_snake_case, clippy::not_unsafe_ptr_arg_deref)]

use std::{
    ffi::{CStr, CString, c_char, c_void},
    sync::Mutex,
};

use serde::Serialize;

use crate::mobile_engine::{MobileDecryptReq, MobileE2eeEngine, MobileEnqueueSendReq};
use crate::voice_call::VoiceCall;

type JniEnv = *mut *const *const c_void;
type JClass = *mut c_void;
type JString = *mut c_void;
type JLong = i64;
type JBoolean = u8;

const SLOT_NEW_STRING_UTF: usize = 167;
const SLOT_GET_STRING_UTF_CHARS: usize = 169;
const SLOT_RELEASE_STRING_UTF_CHARS: usize = 170;

type NewStringUtfFn = unsafe extern "C" fn(JniEnv, *const c_char) -> JString;
type GetStringUtfCharsFn = unsafe extern "C" fn(JniEnv, JString, *mut JBoolean) -> *const c_char;
type ReleaseStringUtfCharsFn = unsafe extern "C" fn(JniEnv, JString, *const c_char);

unsafe fn read_jstring(env: JniEnv, s: JString) -> Option<String> {
    if env.is_null() || s.is_null() {
        return None;
    }
    unsafe {
        let vtable = *env;
        let get_fn: GetStringUtfCharsFn = std::mem::transmute(*vtable.add(SLOT_GET_STRING_UTF_CHARS));
        let rel_fn: ReleaseStringUtfCharsFn = std::mem::transmute(*vtable.add(SLOT_RELEASE_STRING_UTF_CHARS));
        let ptr = get_fn(env, s, std::ptr::null_mut());
        if ptr.is_null() {
            return None;
        }
        let owned = CStr::from_ptr(ptr).to_string_lossy().into_owned();
        rel_fn(env, s, ptr);
        Some(owned)
    }
}

/// Escape any non-ASCII code point as `\uXXXX` (with surrogate pairs for U+10000+) so the returned
/// JSON string is strictly pure ASCII — valid standard JSON AND valid JNI Modified UTF-8 on every ART version.
fn to_ascii_json(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let cp = ch as u32;
        if cp <= 0x7F && cp != 0 {
            out.push(ch);
        } else if cp <= 0xFFFF {
            out.push_str(&format!("\\u{cp:04x}"));
        } else {
            let adj = cp - 0x1_0000;
            let hi = 0xD800 + (adj >> 10);
            let lo = 0xDC00 + (adj & 0x3FF);
            out.push_str(&format!("\\u{hi:04x}\\u{lo:04x}"));
        }
    }
    out
}

unsafe fn make_jstring(env: JniEnv, text: &str) -> JString {
    if env.is_null() {
        return std::ptr::null_mut();
    }
    let ascii = to_ascii_json(text);
    let Ok(cstr) = CString::new(ascii) else {
        return std::ptr::null_mut();
    };
    unsafe {
        let vtable = *env;
        let new_fn: NewStringUtfFn = std::mem::transmute(*vtable.add(SLOT_NEW_STRING_UTF));
        new_fn(env, cstr.as_ptr())
    }
}

fn ok_json<T: Serialize>(val: &T) -> String {
    serde_json::json!({ "ok": val }).to_string()
}

fn err_json(msg: impl ToString) -> String {
    serde_json::json!({ "err": msg.to_string() }).to_string()
}

// --- One call, whole (`voice_call`): told what happens, it answers what to do ---

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeVoiceCall_nativeNew(
    env: JniEnv,
    _cls: JClass,
    identity: JString,
    scope: JString,
    required: JBoolean,
) -> JLong {
    let Some(id) = (unsafe { read_jstring(env, identity) }) else { return 0 };
    let Some(sc) = (unsafe { read_jstring(env, scope) }) else { return 0 };
    match VoiceCall::new(&id, &sc, required != 0) {
        Ok(call) => Box::into_raw(Box::new(Mutex::new(call))) as JLong,
        Err(_) => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeVoiceCall_nativeFree(
    _env: JniEnv,
    _cls: JClass,
    handle: JLong,
) {
    if handle != 0 {
        unsafe { drop(Box::from_raw(handle as *mut Mutex<VoiceCall>)) };
    }
}

/// `event` is a `CallEvent`, the answer a `CallStep`. `now_ms` only has to go forward.
#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeVoiceCall_nativeFeed(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    now_ms: JLong,
    event: JString,
) -> JString {
    let Some(event) = (unsafe { read_jstring(env, event) }) else {
        return unsafe { make_jstring(env, &err_json("null event")) };
    };
    if handle == 0 {
        return unsafe { make_jstring(env, &err_json("invalid call handle")) };
    }
    let call = unsafe { &*(handle as *const Mutex<VoiceCall>) };
    let out = match call.lock() {
        Ok(mut call) => match crate::voice_call::feed_json(&mut call, now_ms.max(0) as u64, &event) {
            Ok(step) => ok_json(&step),
            Err(err) => err_json(err),
        },
        Err(_) => err_json("call lock poisoned"),
    };
    unsafe { make_jstring(env, &out) }
}

// --- Persistent Post-Quantum Messaging E2EE Engine (Android Kotlin JNI) ---

unsafe fn with_engine<R>(handle: JLong, f: impl FnOnce(&mut MobileE2eeEngine) -> R) -> Option<R> {
    if handle == 0 {
        return None;
    }
    let mutex = unsafe { &*(handle as *const Mutex<MobileE2eeEngine>) };
    let mut guard = mutex.lock().ok()?;
    Some(f(&mut guard))
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeOpen(
    env: JniEnv,
    _cls: JClass,
    origin: JString,
    owner_id: JString,
    storage_dir: JString,
    device_prefix: JString,
    with_vault: JBoolean,
) -> JLong {
    let Some(o) = (unsafe { read_jstring(env, origin) }) else { return 0 };
    let Some(u) = (unsafe { read_jstring(env, owner_id) }) else { return 0 };
    let Some(d) = (unsafe { read_jstring(env, storage_dir) }) else { return 0 };
    let Some(p) = (unsafe { read_jstring(env, device_prefix) }) else { return 0 };
    match MobileE2eeEngine::open(&o, &u, &d, &p, with_vault != 0) {
        Ok(engine) => Box::into_raw(Box::new(Mutex::new(engine))) as JLong,
        Err(_) => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeOpenSealed(
    env: JniEnv,
    _cls: JClass,
    origin: JString,
    owner_id: JString,
    storage_dir: JString,
    device_prefix: JString,
    with_vault: JBoolean,
    storage_key_b64: JString,
) -> JLong {
    let Some(o) = (unsafe { read_jstring(env, origin) }) else { return 0 };
    let Some(u) = (unsafe { read_jstring(env, owner_id) }) else { return 0 };
    let Some(d) = (unsafe { read_jstring(env, storage_dir) }) else { return 0 };
    let Some(p) = (unsafe { read_jstring(env, device_prefix) }) else { return 0 };
    let k = unsafe { read_jstring(env, storage_key_b64) };
    match MobileE2eeEngine::open_with_storage_key(&o, &u, &d, &p, with_vault != 0, k.as_deref()) {
        Ok(engine) => Box::into_raw(Box::new(Mutex::new(engine))) as JLong,
        Err(_) => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeSignDmToggle(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    target: JString,
    enabled: JBoolean,
    ts: JLong,
) -> JString {
    let Some(t) = (unsafe { read_jstring(env, target) }) else {
        return unsafe { make_jstring(env, &err_json("null target")) };
    };
    let out = match unsafe { with_engine(handle, |e| e.sign_dm_toggle(&t, enabled != 0, ts.max(0) as u64)) } {
        Some(Ok(val)) => ok_json(&val),
        Some(Err(e)) => err_json(e),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeVerifyDmToggle(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    target: JString,
    actor_account: JString,
    actor_device: JString,
    enabled: JBoolean,
    ts: JLong,
    sig_b64: JString,
) -> JBoolean {
    let Some(t) = (unsafe { read_jstring(env, target) }) else { return 0 };
    let Some(acc) = (unsafe { read_jstring(env, actor_account) }) else { return 0 };
    let Some(dev) = (unsafe { read_jstring(env, actor_device) }) else { return 0 };
    let Some(sig) = (unsafe { read_jstring(env, sig_b64) }) else { return 0 };
    let ok = unsafe {
        with_engine(handle, |e| e.verify_dm_toggle(&t, &acc, &dev, enabled != 0, ts.max(0) as u64, &sig))
    }
    .unwrap_or(false);
    if ok { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeFree(
    _env: JniEnv,
    _cls: JClass,
    handle: JLong,
) {
    if handle != 0 {
        unsafe {
            let _ = Box::from_raw(handle as *mut Mutex<MobileE2eeEngine>);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeOnConnected(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
) -> JString {
    let out = match unsafe { with_engine(handle, |e| e.on_connected()) } {
        Some(ops) => ok_json(&ops),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeHandleServerOp(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    op_json: JString,
) -> JString {
    let Some(raw) = (unsafe { read_jstring(env, op_json) }) else {
        return unsafe { make_jstring(env, &err_json("null op_json")) };
    };
    let out = match unsafe { with_engine(handle, |e| e.handle_server_op(&raw)) } {
        Some(Ok(res)) => ok_json(&res),
        Some(Err(e)) => err_json(e),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeEnqueueSend(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    req_json: JString,
) -> JString {
    let Some(raw) = (unsafe { read_jstring(env, req_json) }) else {
        return unsafe { make_jstring(env, &err_json("null req_json")) };
    };
    let req: MobileEnqueueSendReq = match serde_json::from_str(&raw) {
        Ok(r) => r,
        Err(e) => return unsafe { make_jstring(env, &err_json(format!("invalid req_json: {e}"))) },
    };
    let out = match unsafe { with_engine(handle, |e| e.enqueue_send(req)) } {
        Some(res) => ok_json(&res),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeRequestDeviceSync(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    is_dm: JBoolean,
    target: JString,
) -> JString {
    let Some(t) = (unsafe { read_jstring(env, target) }) else {
        return unsafe { make_jstring(env, &err_json("null target")) };
    };
    let out = match unsafe { with_engine(handle, |e| e.request_device_sync(is_dm != 0, &t)) } {
        Some(op) => ok_json(&op),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeDecryptEnvelope(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    req_json: JString,
) -> JString {
    let Some(raw) = (unsafe { read_jstring(env, req_json) }) else {
        return unsafe { make_jstring(env, &err_json("null req_json")) };
    };
    let req: MobileDecryptReq = match serde_json::from_str(&raw) {
        Ok(r) => r,
        Err(e) => return unsafe { make_jstring(env, &err_json(format!("invalid req_json: {e}"))) },
    };
    let out = match unsafe { with_engine(handle, |e| e.decrypt_envelope(req)) } {
        Some(resp) => ok_json(&resp),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeStatus(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    is_dm: JBoolean,
    target: JString,
) -> JString {
    let t = unsafe { read_jstring(env, target) }.unwrap_or_default();
    let out = match unsafe { with_engine(handle, |e| e.status(is_dm != 0, &t)) } {
        Some(st) => ok_json(&st),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeUnlockRecovery(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
    recovery_key: JString,
) -> JString {
    let Some(k) = (unsafe { read_jstring(env, recovery_key) }) else {
        return unsafe { make_jstring(env, &err_json("null recovery_key")) };
    };
    let out = match unsafe { with_engine(handle, |e| e.unlock_with_recovery_key(&k)) } {
        Some(Ok(ops)) => ok_json(&ops),
        Some(Err(e)) => err_json(e),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeResetVault(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
) -> JString {
    let out = match unsafe { with_engine(handle, |e| e.reset_vault()) } {
        Some(Ok((recovery_key, outbound_ops))) => ok_json(&serde_json::json!({
            "recovery_key": recovery_key,
            "outbound_ops": outbound_ops,
        })),
        Some(Err(e)) => err_json(e),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeWipeOnLogout(
    env: JniEnv,
    _cls: JClass,
    handle: JLong,
) -> JString {
    let out = match unsafe { with_engine(handle, |e| e.wipe_on_logout()) } {
        Some(()) => ok_json(&true),
        None => err_json("invalid engine handle"),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeEncryptAttachmentB64(
    env: JniEnv,
    _cls: JClass,
    plaintext_b64: JString,
) -> JString {
    let Some(raw) = (unsafe { read_jstring(env, plaintext_b64) }) else {
        return unsafe { make_jstring(env, &err_json("null plaintext_b64")) };
    };
    let out = match MobileE2eeEngine::encrypt_attachment_b64(&raw) {
        Ok(v) => ok_json(&v),
        Err(e) => err_json(e),
    };
    unsafe { make_jstring(env, &out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn Java_gg_rooftop_Rooftop_core_crypto_NativeE2eeEngine_nativeDecryptAttachmentB64(
    env: JniEnv,
    _cls: JClass,
    ciphertext_b64: JString,
    key_b64: JString,
    iv_b64: JString,
    sha256_hex: JString,
) -> JString {
    let Some(ct) = (unsafe { read_jstring(env, ciphertext_b64) }) else {
        return unsafe { make_jstring(env, &err_json("null ciphertext_b64")) };
    };
    let Some(key) = (unsafe { read_jstring(env, key_b64) }) else {
        return unsafe { make_jstring(env, &err_json("null key_b64")) };
    };
    let Some(iv) = (unsafe { read_jstring(env, iv_b64) }) else {
        return unsafe { make_jstring(env, &err_json("null iv_b64")) };
    };
    let Some(sha) = (unsafe { read_jstring(env, sha256_hex) }) else {
        return unsafe { make_jstring(env, &err_json("null sha256_hex")) };
    };
    let out = match MobileE2eeEngine::decrypt_attachment_b64(&ct, &key, &iv, &sha) {
        Ok(p) => ok_json(&p),
        Err(e) => err_json(e),
    };
    unsafe { make_jstring(env, &out) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_json_escapes_non_ascii_and_emoji_for_jni_modified_utf8() {
        let raw = serde_json::json!({ "ok": "Café 🔒 é" }).to_string();
        let ascii = to_ascii_json(&raw);
        assert!(ascii.is_ascii());
        let parsed: serde_json::Value = serde_json::from_str(&ascii).unwrap();
        assert_eq!(parsed["ok"], "Café 🔒 é");
    }
}
