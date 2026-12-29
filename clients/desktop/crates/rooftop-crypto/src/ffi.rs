//! C FFI surface for native mobile clients (iOS Swift / Android JNI) sharing the exact same
//! Post-Quantum OpenMLS X-Wing (`MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519`) implementation
//! as desktop and WebAssembly.
//!
//! All structured outputs return a newly allocated UTF-8 JSON C string formatted as either:
//! `{"ok": <payload>}` or `{"err": "<message>"}`.
//! Callers MUST release every returned string with `rooftop_crypto_string_free`.

use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};

use serde::Serialize;

use crate::mobile_engine::{MobileDecryptReq, MobileE2eeEngine, MobileEnqueueSendReq};
use crate::voice_call::VoiceCall;

pub struct RooftopE2eeEngineHandle {
    engine: MobileE2eeEngine,
}

#[derive(Serialize)]
struct FfiOk<T: Serialize> {
    ok: T,
}

#[derive(Serialize)]
struct FfiErr<'a> {
    err: &'a str,
}

fn to_cstring(json: String) -> *mut c_char {
    // JSON strings never contain raw NUL bytes; fall back defensively if serialization ever did.
    match CString::new(json) {
        Ok(s) => s.into_raw(),
        Err(_) => CString::new(r#"{"err":"nul byte in ffi output"}"#)
            .expect("static error JSON")
            .into_raw(),
    }
}

fn ok_json<T: Serialize>(value: &T) -> *mut c_char {
    match serde_json::to_string(&FfiOk { ok: value }) {
        Ok(s) => to_cstring(s),
        Err(e) => err_json(&format!("serialize: {e}")),
    }
}

fn err_json(message: &str) -> *mut c_char {
    let s = serde_json::to_string(&FfiErr { err: message })
        .unwrap_or_else(|_| r#"{"err":"serialization failure"}"#.to_string());
    to_cstring(s)
}

unsafe fn read_str<'a>(ptr: *const c_char) -> Result<&'a str, &'static str> {
    if ptr.is_null() {
        return Err("null string pointer");
    }
    unsafe { CStr::from_ptr(ptr) }
        .to_str()
        .map_err(|_| "invalid utf-8")
}

/// Free any string returned by these functions.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_crypto_string_free(ptr: *mut c_char) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(CString::from_raw(ptr));
    }
}

/// One call, whole (`voice_call`): `rooftop_voice_call_feed` is told what happens, and answers what to do.
pub struct RooftopVoiceCallHandle {
    call: VoiceCall,
}

/// Returns NULL on error (writing an optional JSON error into `err_out` if non-null). `required`: the server
/// announced encryption with the pass.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_voice_call_new(
    identity: *const c_char,
    scope: *const c_char,
    required: u8,
    err_out: *mut *mut c_char,
) -> *mut RooftopVoiceCallHandle {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let id = unsafe { read_str(identity) }.map_err(|e| e.to_string())?;
        let sc = unsafe { read_str(scope) }.map_err(|e| e.to_string())?;
        VoiceCall::new(id, sc, required != 0).map_err(|e| e.to_string())
    }));
    let err = match result {
        Ok(Ok(call)) => return Box::into_raw(Box::new(RooftopVoiceCallHandle { call })),
        Ok(Err(msg)) => msg,
        Err(_) => "panic in rooftop_voice_call_new".to_string(),
    };
    if !err_out.is_null() {
        unsafe { *err_out = err_json(&err) };
    }
    std::ptr::null_mut()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_voice_call_free(handle: *mut RooftopVoiceCallHandle) {
    if !handle.is_null() {
        unsafe { drop(Box::from_raw(handle)) };
    }
}

/// `event_json` is a `CallEvent`, the answer a `CallStep` (`{"ok": {"acts": [...], "next": ms|null}}`). `now_ms` only
/// has to go forward.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_voice_call_feed(
    handle: *mut RooftopVoiceCallHandle,
    now_ms: u64,
    event_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let event = unsafe { read_str(event_json) }.map_err(|e| e.to_string())?;
        let h = unsafe { &mut *handle };
        crate::voice_call::feed_json(&mut h.call, now_ms, event)
    }));
    match res {
        Ok(Ok(step)) => ok_json(&step),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in voice_call_feed"),
    }
}

// MARK: - Persistent Post-Quantum Messaging E2EE Engine (iOS Swift C FFI)

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_open(
    origin: *const c_char,
    owner_id: *const c_char,
    storage_dir: *const c_char,
    device_prefix: *const c_char,
    with_vault: u8,
    err_out: *mut *mut c_char,
) -> *mut RooftopE2eeEngineHandle {
    unsafe {
        rooftop_e2ee_engine_open_sealed(
            origin,
            owner_id,
            storage_dir,
            device_prefix,
            with_vault,
            std::ptr::null(),
            err_out,
        )
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_open_sealed(
    origin: *const c_char,
    owner_id: *const c_char,
    storage_dir: *const c_char,
    device_prefix: *const c_char,
    with_vault: u8,
    storage_key_b64: *const c_char,
    err_out: *mut *mut c_char,
) -> *mut RooftopE2eeEngineHandle {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let o = unsafe { read_str(origin) }.map_err(|e| e.to_string())?;
        let u = unsafe { read_str(owner_id) }.map_err(|e| e.to_string())?;
        let d = unsafe { read_str(storage_dir) }.map_err(|e| e.to_string())?;
        let p = unsafe { read_str(device_prefix) }.map_err(|e| e.to_string())?;
        let k = if storage_key_b64.is_null() {
            None
        } else {
            Some(unsafe { read_str(storage_key_b64) }.map_err(|e| e.to_string())?)
        };
        MobileE2eeEngine::open_with_storage_key(o, u, d, p, with_vault != 0, k)
    }));
    match result {
        Ok(Ok(engine)) => Box::into_raw(Box::new(RooftopE2eeEngineHandle { engine })),
        Ok(Err(msg)) => {
            if !err_out.is_null() {
                unsafe { *err_out = err_json(&msg) };
            }
            std::ptr::null_mut()
        }
        Err(_) => {
            if !err_out.is_null() {
                unsafe { *err_out = err_json("panic in rooftop_e2ee_engine_open_sealed") };
            }
            std::ptr::null_mut()
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_sign_dm_toggle(
    handle: *const RooftopE2eeEngineHandle,
    target: *const c_char,
    enabled: u8,
    ts: u64,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let t = unsafe { read_str(target) }.map_err(|e| e.to_string())?;
        unsafe { &*handle }.engine.sign_dm_toggle(t, enabled != 0, ts)
    }));
    match res {
        Ok(Ok(val)) => ok_json(&val),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in sign_dm_toggle"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_verify_dm_toggle(
    handle: *const RooftopE2eeEngineHandle,
    target: *const c_char,
    actor_account: *const c_char,
    actor_device: *const c_char,
    enabled: u8,
    ts: u64,
    sig_b64: *const c_char,
) -> u8 {
    if handle.is_null() {
        return 0;
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let t = unsafe { read_str(target) }.ok()?;
        let acc = unsafe { read_str(actor_account) }.ok()?;
        let dev = unsafe { read_str(actor_device) }.ok()?;
        let sig = unsafe { read_str(sig_b64) }.ok()?;
        Some(unsafe { &*handle }.engine.verify_dm_toggle(t, acc, dev, enabled != 0, ts, sig))
    }));
    if matches!(res, Ok(Some(true))) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_free(handle: *mut RooftopE2eeEngineHandle) {
    if handle.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(handle));
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_on_connected(
    handle: *mut RooftopE2eeEngineHandle,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    match catch_unwind(AssertUnwindSafe(|| unsafe { &mut *handle }.engine.on_connected())) {
        Ok(ops) => ok_json(&ops),
        Err(_) => err_json("panic in on_connected"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_handle_server_op(
    handle: *mut RooftopE2eeEngineHandle,
    op_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let raw = unsafe { read_str(op_json) }.map_err(|e| e.to_string())?;
        unsafe { &mut *handle }.engine.handle_server_op(raw)
    }));
    match res {
        Ok(Ok(out)) => ok_json(&out),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in handle_server_op"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_enqueue_send(
    handle: *mut RooftopE2eeEngineHandle,
    req_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let raw = unsafe { read_str(req_json) }.map_err(|e| e.to_string())?;
        let req: MobileEnqueueSendReq =
            serde_json::from_str(raw).map_err(|e| format!("invalid req_json: {e}"))?;
        Ok::<_, String>(unsafe { &mut *handle }.engine.enqueue_send(req))
    }));
    match res {
        Ok(Ok(out)) => ok_json(&out),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in enqueue_send"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_request_device_sync(
    handle: *mut RooftopE2eeEngineHandle,
    is_dm: u8,
    target: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let t = unsafe { read_str(target) }.map_err(|e| e.to_string())?;
        Ok::<_, String>(unsafe { &mut *handle }.engine.request_device_sync(is_dm != 0, t))
    }));
    match res {
        Ok(Ok(op)) => ok_json(&op),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in request_device_sync"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_decrypt_envelope(
    handle: *mut RooftopE2eeEngineHandle,
    req_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let raw = unsafe { read_str(req_json) }.map_err(|e| e.to_string())?;
        let req: MobileDecryptReq =
            serde_json::from_str(raw).map_err(|e| format!("invalid req_json: {e}"))?;
        Ok::<_, String>(unsafe { &mut *handle }.engine.decrypt_envelope(req))
    }));
    match res {
        Ok(Ok(resp)) => ok_json(&resp),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in decrypt_envelope"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_status(
    handle: *const RooftopE2eeEngineHandle,
    is_dm: u8,
    target: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let t = if target.is_null() {
            ""
        } else {
            unsafe { read_str(target) }.map_err(|e| e.to_string())?
        };
        Ok::<_, String>(unsafe { &*handle }.engine.status(is_dm != 0, t))
    }));
    match res {
        Ok(Ok(st)) => ok_json(&st),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in status"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_unlock_recovery(
    handle: *mut RooftopE2eeEngineHandle,
    recovery_key: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let k = unsafe { read_str(recovery_key) }.map_err(|e| e.to_string())?;
        unsafe { &mut *handle }.engine.unlock_with_recovery_key(k)
    }));
    match res {
        Ok(Ok(ops)) => ok_json(&ops),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in unlock_recovery"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_reset_vault(
    handle: *mut RooftopE2eeEngineHandle,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    let res = catch_unwind(AssertUnwindSafe(|| unsafe { &mut *handle }.engine.reset_vault()));
    match res {
        Ok(Ok((recovery_key, outbound_ops))) => ok_json(&serde_json::json!({
            "recovery_key": recovery_key,
            "outbound_ops": outbound_ops,
        })),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in reset_vault"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_engine_wipe_on_logout(
    handle: *mut RooftopE2eeEngineHandle,
) -> *mut c_char {
    if handle.is_null() {
        return err_json("null handle");
    }
    match catch_unwind(AssertUnwindSafe(|| unsafe { &mut *handle }.engine.wipe_on_logout())) {
        Ok(()) => ok_json(&true),
        Err(_) => err_json("panic in wipe_on_logout"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_encrypt_attachment_b64(
    plaintext_b64: *const c_char,
) -> *mut c_char {
    let res = catch_unwind(AssertUnwindSafe(|| {
        let b64 = unsafe { read_str(plaintext_b64) }.map_err(|e| e.to_string())?;
        MobileE2eeEngine::encrypt_attachment_b64(b64)
    }));
    match res {
        Ok(Ok(val)) => ok_json(&val),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in encrypt_attachment_b64"),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rooftop_e2ee_decrypt_attachment_b64(
    ciphertext_b64: *const c_char,
    key_b64: *const c_char,
    iv_b64: *const c_char,
    sha256_hex: *const c_char,
) -> *mut c_char {
    let res = catch_unwind(AssertUnwindSafe(|| {
        let ct = unsafe { read_str(ciphertext_b64) }.map_err(|e| e.to_string())?;
        let key = unsafe { read_str(key_b64) }.map_err(|e| e.to_string())?;
        let iv = unsafe { read_str(iv_b64) }.map_err(|e| e.to_string())?;
        let sha = unsafe { read_str(sha256_hex) }.map_err(|e| e.to_string())?;
        MobileE2eeEngine::decrypt_attachment_b64(ct, key, iv, sha)
    }));
    match res {
        Ok(Ok(plain_b64)) => ok_json(&plain_b64),
        Ok(Err(e)) => err_json(&e),
        Err(_) => err_json("panic in decrypt_attachment_b64"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn take_json(ptr: *mut c_char) -> Value {
        assert!(!ptr.is_null());
        let s = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_string();
        unsafe { rooftop_crypto_string_free(ptr) };
        serde_json::from_str(&s).unwrap()
    }

    /// Told an event, one side answers; its keys are said to be in place at once, as an app does.
    fn tell(call: *mut RooftopVoiceCallHandle, event: Value) -> Vec<Value> {
        let text = CString::new(event.to_string()).unwrap();
        let mut acts = take_json(unsafe { rooftop_voice_call_feed(call, 1, text.as_ptr()) })["ok"]["acts"].as_array().unwrap().clone();
        for keys in acts.clone().iter().filter(|act| act["act"] == "keys") {
            acts.extend(tell(call, serde_json::json!({ "on": "installed", "seq": keys["seq"], "ok": true })));
        }
        acts
    }

    fn first<'a>(acts: &'a [Value], act: &str) -> &'a Value {
        acts.iter().find(|one| one["act"] == act).unwrap_or_else(|| panic!("no {act} in {acts:?}"))
    }

    #[test]
    fn two_phones_end_up_with_the_same_keys() {
        let open = |who: &str| {
            let (id, scope) = (CString::new(who).unwrap(), CString::new("rooftop-voice-v1:22:https://hub.rooftop.gg:ch-1").unwrap());
            let call = unsafe { rooftop_voice_call_new(id.as_ptr(), scope.as_ptr(), 1, std::ptr::null_mut()) };
            assert!(!call.is_null());
            call
        };
        let (alice, bob) = (open("alice"), open("bob"));
        tell(alice, serde_json::json!({ "on": "start" }));
        let asked = first(&tell(bob, serde_json::json!({ "on": "start" })), "send")["op"].clone();
        tell(alice, serde_json::json!({ "on": "server", "op": { "op": "state", "epoch": 0, "committer": "alice", "inGroup": ["alice"] } }));
        let commit = first(
            &tell(alice, serde_json::json!({ "on": "server", "op": { "op": "pending", "id": "bob", "keyPackage": asked["keyPackage"] } })),
            "send",
        )["op"]
            .clone();
        let welcomed = tell(bob, serde_json::json!({ "on": "server", "op": { "op": "welcome", "epoch": 1, "welcome": commit["welcome"], "from": "alice" } }));
        let confirmed = tell(alice, serde_json::json!({ "on": "server", "op": { "op": "commit_ack", "epoch": 1 } }));
        assert_eq!(first(&welcomed, "keys")["snapshot"], first(&confirmed, "keys")["snapshot"]);
        assert_eq!(first(&welcomed, "keys")["snapshot"]["sender_keys"].as_array().unwrap().len(), 2);

        // What cannot be read is an error, never a crash.
        let nonsense = CString::new("{\"on\":\"dance\"}").unwrap();
        assert!(take_json(unsafe { rooftop_voice_call_feed(alice, 1, nonsense.as_ptr()) })["err"].is_string());
        assert!(take_json(unsafe { rooftop_voice_call_feed(std::ptr::null_mut(), 1, nonsense.as_ptr()) })["err"].is_string());
        unsafe {
            rooftop_voice_call_free(alice);
            rooftop_voice_call_free(bob);
        }
    }
}
