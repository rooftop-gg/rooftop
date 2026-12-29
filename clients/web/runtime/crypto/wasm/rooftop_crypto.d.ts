/* tslint:disable */
/* eslint-disable */

export class WasmEncryptedAttachment {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly ciphertext: Uint8Array;
    readonly metaJson: string;
}

export class WasmMessagingMlsClient {
    free(): void;
    [Symbol.dispose](): void;
    clearPendingCommit(scope: string): void;
    commitConfirmedJson(scope: string): string;
    createGroupJson(scope: string): string;
    decryptMessageLive(scope: string, sender_account: string, envelope_json: string): string;
    decryptMessage(scope: string, sender_account: string, envelope_json: string): string;
    dropGroup(scope: string): void;
    encryptMessageJson(scope: string, plaintext: string): string;
    exportEncryptedStateJson(origin: string, amk_b64: string): string;
    exportKeyringJson(): string;
    generateKeyPackagesJson(count: number): string;
    hasGroup(scope: string): boolean;
    hasPendingCommit(scope: string): boolean;
    static importEncryptedState(origin: string, expected_account_id: string, expected_device_id: string, amk_b64: string, sealed_json: string): WasmMessagingMlsClient;
    joinFromWelcomeVerifiedJson(expected_scope: string, welcome_b64: string, expected_keys_json: string): string;
    mergeKeyringJson(json: string): number;
    constructor(account_id: string, device_id: string);
    processCommitVerifiedJson(scope: string, commit_b64: string, expected_keys_json: string): string;
    signDmToggle(scope: string, enabled: boolean, ts: number): string;
    snapshotJson(scope: string): string;
    stageSelfUpdateJson(scope: string): string;
    stageSyncDevicesJson(scope: string, add_devices_json: string, remove_credentials_json: string): string;
    takeDroppedScopesJson(): string;
    verifyDmToggle(scope: string, actor_account: string, actor_device: string, enabled: boolean, ts: number, sig_b64: string, kt_fallback_pub_b64?: string | null): boolean;
    readonly accountId: string;
    readonly deviceId: string;
    readonly identityPubB64: string;
    readonly ownCredential: string;
}

/**
 * One call, whole (`voice_call`): fed what happens as JSON, it answers what to do.
 */
export class WasmVoiceCall {
    free(): void;
    [Symbol.dispose](): void;
    feed(now_ms: number, event: string): string;
    constructor(identity: string, group_scope: string, required: boolean);
    report(): string;
}

export class WasmVoiceMlsSession {
    free(): void;
    [Symbol.dispose](): void;
    clearPendingCommit(): void;
    commitConfirmedJson(): string;
    createGroupJson(): string;
    hasPendingCommit(): boolean;
    isActive(): boolean;
    joinFromWelcomeJson(welcome_b64: string): string;
    keyPackageB64(): string;
    constructor(identity: string, group_scope: string);
    processCommitJson(commit_b64: string): string;
    refreshKeyPackage(): string;
    snapshotJson(): string;
    stageSelfUpdateJson(): string;
    stageSyncMembersJson(add_peers_json: string, remove_ids_json: string): string;
    readonly suite: string;
}

export function decryptAttachment(ciphertext: Uint8Array | number[], key_b64: string, iv_b64: string, expected_sha256_hex: string): Uint8Array;

export function encryptAttachment(plaintext: Uint8Array | number[]): WasmEncryptedAttachment;

export function generateAmkB64(): string;

export function generateRecoveryKey(): string;

export function openVaultBlobBytes(origin: string, account_id: string, purpose: string, amk_b64: string, blob_json: string): Uint8Array;

export function parseRecoveryKeyB64(input: string): string;

export function prfEvalSaltBytes(origin: string, account_id: string): Uint8Array;

export function sealVaultBlobJson(origin: string, account_id: string, purpose: string, amk_b64: string, plaintext: Uint8Array | number[]): string;

export function unwrapAmkB64(origin: string, account_id: string, mode: string, secret_b64: string, blob_json: string): string;

export function verifyKtProofBundleJson(expected_origin: string, expected_owner_id: string, bundle_json: string, previous_checkpoint_json?: string | null): string;

export function verifyKtSthJson(expected_origin: string, sth_json: string): string;

export function wrapAmkJson(origin: string, account_id: string, mode: string, secret_b64: string, amk_b64: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmencryptedattachment_free: (a: number, b: number) => void;
    readonly __wbg_wasmmessagingmlsclient_free: (a: number, b: number) => void;
    readonly __wbg_wasmvoicecall_free: (a: number, b: number) => void;
    readonly __wbg_wasmvoicemlssession_free: (a: number, b: number) => void;
    readonly decryptAttachment: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly encryptAttachment: (a: number, b: number) => [number, number, number];
    readonly generateAmkB64: () => [number, number, number, number];
    readonly generateRecoveryKey: () => [number, number, number, number];
    readonly openVaultBlobBytes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly parseRecoveryKeyB64: (a: number, b: number) => [number, number, number, number];
    readonly prfEvalSaltBytes: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly sealVaultBlobJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly unwrapAmkB64: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly verifyKtProofBundleJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly verifyKtSthJson: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly wasmencryptedattachment_ciphertext: (a: number) => [number, number];
    readonly wasmencryptedattachment_metaJson: (a: number) => [number, number];
    readonly wasmmessagingmlsclient_accountId: (a: number) => [number, number];
    readonly wasmmessagingmlsclient_clearPendingCommit: (a: number, b: number, c: number) => [number, number];
    readonly wasmmessagingmlsclient_commitConfirmedJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_createGroupJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_decryptMessage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_decryptMessageLive: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_deviceId: (a: number) => [number, number];
    readonly wasmmessagingmlsclient_dropGroup: (a: number, b: number, c: number) => void;
    readonly wasmmessagingmlsclient_encryptMessageJson: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_exportEncryptedStateJson: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_exportKeyringJson: (a: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_generateKeyPackagesJson: (a: number, b: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_hasGroup: (a: number, b: number, c: number) => number;
    readonly wasmmessagingmlsclient_hasPendingCommit: (a: number, b: number, c: number) => number;
    readonly wasmmessagingmlsclient_identityPubB64: (a: number) => [number, number];
    readonly wasmmessagingmlsclient_importEncryptedState: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number];
    readonly wasmmessagingmlsclient_joinFromWelcomeVerifiedJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_mergeKeyringJson: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmmessagingmlsclient_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly wasmmessagingmlsclient_ownCredential: (a: number) => [number, number];
    readonly wasmmessagingmlsclient_processCommitVerifiedJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_signDmToggle: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_snapshotJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_stageSelfUpdateJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_stageSyncDevicesJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_takeDroppedScopesJson: (a: number) => [number, number, number, number];
    readonly wasmmessagingmlsclient_verifyDmToggle: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => number;
    readonly wasmvoicecall_feed: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly wasmvoicecall_new: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly wasmvoicecall_report: (a: number) => [number, number];
    readonly wasmvoicemlssession_clearPendingCommit: (a: number) => [number, number];
    readonly wasmvoicemlssession_commitConfirmedJson: (a: number) => [number, number, number, number];
    readonly wasmvoicemlssession_createGroupJson: (a: number) => [number, number, number, number];
    readonly wasmvoicemlssession_hasPendingCommit: (a: number) => number;
    readonly wasmvoicemlssession_isActive: (a: number) => number;
    readonly wasmvoicemlssession_joinFromWelcomeJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmvoicemlssession_keyPackageB64: (a: number) => [number, number];
    readonly wasmvoicemlssession_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly wasmvoicemlssession_processCommitJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmvoicemlssession_refreshKeyPackage: (a: number) => [number, number, number, number];
    readonly wasmvoicemlssession_snapshotJson: (a: number) => [number, number, number, number];
    readonly wasmvoicemlssession_stageSelfUpdateJson: (a: number) => [number, number, number, number];
    readonly wasmvoicemlssession_stageSyncMembersJson: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmvoicemlssession_suite: (a: number) => [number, number];
    readonly wrapAmkJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
