#ifndef ROOFTOP_CRYPTO_H
#define ROOFTOP_CRYPTO_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct RooftopE2eeEngineHandle RooftopE2eeEngineHandle;
typedef struct RooftopVoiceCallHandle RooftopVoiceCallHandle;

void rooftop_crypto_string_free(char *ptr);

/* One call, whole: told what happens (a CallEvent), it answers what to do (a CallStep). See voice_call.rs. */
RooftopVoiceCallHandle *rooftop_voice_call_new(
    const char *identity,
    const char *scope,
    uint8_t required,
    char **err_out
);
void rooftop_voice_call_free(RooftopVoiceCallHandle *handle);
char *rooftop_voice_call_feed(RooftopVoiceCallHandle *handle, uint64_t now_ms, const char *event_json);

/* Persistent Post-Quantum Messaging E2EE Engine (OpenMLS X-Wing + Vault + KT + Attachments) */
RooftopE2eeEngineHandle *rooftop_e2ee_engine_open(
    const char *origin,
    const char *owner_id,
    const char *storage_dir,
    const char *device_prefix,
    uint8_t with_vault,
    char **err_out
);
RooftopE2eeEngineHandle *rooftop_e2ee_engine_open_sealed(
    const char *origin,
    const char *owner_id,
    const char *storage_dir,
    const char *device_prefix,
    uint8_t with_vault,
    const char *storage_key_b64,
    char **err_out
);
char *rooftop_e2ee_engine_sign_dm_toggle(
    const RooftopE2eeEngineHandle *handle,
    const char *target,
    uint8_t enabled,
    uint64_t ts
);
uint8_t rooftop_e2ee_engine_verify_dm_toggle(
    const RooftopE2eeEngineHandle *handle,
    const char *target,
    const char *actor_account,
    const char *actor_device,
    uint8_t enabled,
    uint64_t ts,
    const char *sig_b64
);
void rooftop_e2ee_engine_free(RooftopE2eeEngineHandle *handle);
char *rooftop_e2ee_engine_on_connected(RooftopE2eeEngineHandle *handle);
char *rooftop_e2ee_engine_handle_server_op(RooftopE2eeEngineHandle *handle, const char *op_json);
char *rooftop_e2ee_engine_enqueue_send(RooftopE2eeEngineHandle *handle, const char *req_json);
char *rooftop_e2ee_engine_request_device_sync(RooftopE2eeEngineHandle *handle, uint8_t is_dm, const char *target);
char *rooftop_e2ee_engine_decrypt_envelope(RooftopE2eeEngineHandle *handle, const char *req_json);
char *rooftop_e2ee_engine_status(const RooftopE2eeEngineHandle *handle, uint8_t is_dm, const char *target);
char *rooftop_e2ee_engine_unlock_recovery(RooftopE2eeEngineHandle *handle, const char *recovery_key);
char *rooftop_e2ee_engine_reset_vault(RooftopE2eeEngineHandle *handle);
char *rooftop_e2ee_engine_wipe_on_logout(RooftopE2eeEngineHandle *handle);
char *rooftop_e2ee_encrypt_attachment_b64(const char *plaintext_b64);
char *rooftop_e2ee_decrypt_attachment_b64(
    const char *ciphertext_b64,
    const char *key_b64,
    const char *iv_b64,
    const char *sha256_hex
);

#ifdef __cplusplus
}
#endif

#endif /* ROOFTOP_CRYPTO_H */
