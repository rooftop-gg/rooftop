package gg.rooftop.Rooftop.core.storage

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import gg.rooftop.Rooftop.core.crypto.E2EE_FILES
import gg.rooftop.Rooftop.core.model.withDraftLang
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.SOUND_VOLUME
import gg.rooftop.Rooftop.core.model.keepRecentLangs
import gg.rooftop.Rooftop.core.model.normalizeCustomServers
import gg.rooftop.Rooftop.core.model.translateLangOf
import gg.rooftop.Rooftop.core.net.KeptSpaceLayout
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Local persistent settings & session state stored privately on the Android device.
 *
 * Includes persisted Feedback drafts (never lost if the modal is closed accidentally),
 * recent login emails, translation target & recent languages, per-channel auto-translate
 * toggles, and theme/palette choices.
 */
class AppPrefs(context: Context) {
    private val appFilesDir: File = context.filesDir
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    init {
        if (prefs.contains(KEY_UNASKED_EMAILS)) prefs.edit().remove(KEY_UNASKED_EMAILS).apply()
    }

    var sessionCookie: String?
        get() = prefs.getString(KEY_COOKIE, null)?.takeIf { it.isNotBlank() }
        set(value) {
            prefs.edit().apply {
                if (value.isNullOrBlank()) remove(KEY_COOKIE) else putString(KEY_COOKIE, value)
            }.apply()
        }

    /** Launches that tried to read the old web shell's storage; [LEGACY_SHELL_DONE] once there is nothing left to take. */
    var legacyShellReads: Int
        get() = prefs.getInt(KEY_LEGACY_SHELL, 0)
        set(value) = prefs.edit().putInt(KEY_LEGACY_SHELL, value).apply()

    /** The guide of the Lobby, hidden on this phone. */
    var lobbyGuideHidden: Boolean
        get() = prefs.getBoolean(KEY_LOBBY_GUIDE_HIDDEN, false)
        set(value) = prefs.edit().putBoolean(KEY_LOBBY_GUIDE_HIDDEN, value).apply()

    var paletteId: String
        get() = prefs.getString(KEY_PALETTE, "obsidian") ?: "obsidian"
        set(value) = prefs.edit().putString(KEY_PALETTE, value).apply()

    var ambianceId: String
        get() = prefs.getString(KEY_AMBIANCE, "none") ?: "none"
        set(value) = prefs.edit().putString(KEY_AMBIANCE, value).apply()

    var fontScale: Float
        get() = prefs.getFloat(KEY_FONT_SCALE, 1.0f).coerceIn(0.85f, 1.30f)
        set(value) = prefs.edit().putFloat(KEY_FONT_SCALE, value.coerceIn(0.85f, 1.30f)).apply()

    var language: String
        get() = prefs.getString(KEY_LANG, null) ?: defaultDeviceLang()
        set(value) = prefs.edit().putString(KEY_LANG, value).apply()

    /** The addresses someone asked this phone to remember, on the sign-in. */
    var recentEmails: List<String>
        get() {
            val raw = prefs.getString(KEY_RECENT_EMAILS, null) ?: return emptyList()
            return runCatching { json.decodeFromString<List<String>>(raw) }.getOrDefault(emptyList())
        }
        set(value) {
            val cleaned = value.map { it.trim().lowercase() }.filter { it.contains('@') }.distinct().take(5)
            prefs.edit().putString(KEY_RECENT_EMAILS, json.encodeToString(cleaned)).apply()
        }

    fun addRecentEmail(email: String) {
        val clean = email.trim().lowercase()
        if (!clean.contains('@')) return
        recentEmails = listOf(clean) + recentEmails.filterNot { it == clean }
    }

    fun forgetRecentEmail(email: String) {
        recentEmails = recentEmails.filterNot { it == email.trim().lowercase() }
    }

    /** Auto-saved feedback draft so closing the sheet accidentally never loses typed text. */
    var feedbackDraft: String
        get() = prefs.getString(KEY_FEEDBACK_DRAFT, "") ?: ""
        set(value) = prefs.edit().putString(KEY_FEEDBACK_DRAFT, value).apply()

    /** How loud one hears each person, as `VoiceHearing` writes it; null when everyone is as they send it. */
    var heardVoices: String?
        get() = prefs.getString(KEY_HEARD_VOICES, null)
        set(value) = prefs.edit().putString(KEY_HEARD_VOICES, value).apply()

    /** The sounds of the soundbox kept at hand, by their key (`SoundRules.kt`). */
    var soundFavorites: List<String>
        get() = prefs.getString(KEY_SOUND_FAVORITES, null)?.let { raw -> runCatching { json.decodeFromString<List<String>>(raw) }.getOrNull() }.orEmpty()
        set(value) = prefs.edit().putString(KEY_SOUND_FAVORITES, json.encodeToString(value)).apply()

    /** The sound played when one comes into a voice room, by its key. */
    var entranceSound: String?
        get() = prefs.getString(KEY_ENTRANCE_SOUND, null)
        set(value) = prefs.edit().putString(KEY_ENTRANCE_SOUND, value).apply()

    /** How loud the soundbox plays on this phone, from 0 to 1. */
    var soundVolume: Float
        get() = prefs.getFloat(KEY_SOUND_VOLUME, SOUND_VOLUME).coerceIn(0f, 1f)
        set(value) = prefs.edit().putFloat(KEY_SOUND_VOLUME, value).apply()

    /** The language chosen to translate into; null follows the app's. One the server does not take counts as none. */
    var translateLang: String?
        get() = translateLangOf(prefs.getString(KEY_TRANSLATE_LANG, null))?.code
        set(value) {
            val code = translateLangOf(value)?.code
            val edit = prefs.edit().putString(KEY_TRANSLATE_LANG, code)
            if (code != null) edit.putString(KEY_RECENT_TRANSLATE_LANGS, json.encodeToString(keepRecentLangs(recentTranslateLangs, code)))
            edit.apply()
        }

    var homeCatchupHiddenServers: Set<String>
        get() = normalizeHiddenCatchupServers(
            prefs.getString(KEY_HOME_CATCHUP_HIDDEN_SERVERS, null)
                ?.let { raw -> runCatching { json.decodeFromString<List<String>>(raw) }.getOrNull() }
                .orEmpty(),
        ).toSet()
        set(value) {
            val clean = normalizeHiddenCatchupServers(value.sorted())
            val edit = prefs.edit()
            if (clean.isEmpty()) edit.remove(KEY_HOME_CATCHUP_HIDDEN_SERVERS)
            else edit.putString(KEY_HOME_CATCHUP_HIDDEN_SERVERS, json.encodeToString(clean))
            edit.apply()
        }

    val recentTranslateLangs: List<String>
        get() = keepRecentLangs(
            prefs.getString(KEY_RECENT_TRANSLATE_LANGS, null)
                ?.let { raw -> runCatching { json.decodeFromString<List<String>>(raw) }.getOrNull() }
                .orEmpty(),
        )

    /** The language one answers in, by conversation: apart from the one messages are read in. */
    val draftTranslateLangs: Map<String, String>
        get() = prefs.getString(KEY_DRAFT_TRANSLATE_LANGS, null)
            ?.let { raw -> runCatching { json.decodeFromString<Map<String, String>>(raw) }.getOrNull() }
            .orEmpty()

    fun setDraftTranslateLang(conversation: String, code: String?) {
        val edit = prefs.edit().putString(KEY_DRAFT_TRANSLATE_LANGS, json.encodeToString(withDraftLang(draftTranslateLangs, conversation, code)))
        if (code != null) edit.putString(KEY_RECENT_TRANSLATE_LANGS, json.encodeToString(keepRecentLangs(recentTranslateLangs, code)))
        edit.apply()
    }

    fun forgetDraftTranslateLangs() = prefs.edit().remove(KEY_DRAFT_TRANSLATE_LANGS).apply()

    /** Whether the chat offers to translate at all. */
    var translateOn: Boolean
        get() = prefs.getBoolean(KEY_TRANSLATE_ON, true)
        set(value) = prefs.edit().putBoolean(KEY_TRANSLATE_ON, value).apply()

    /** The conversations translated as a whole, rooms and private ones ([autoTranslateKey]). */
    var autoTranslateChannels: Set<String>
        get() = prefs.getStringSet(KEY_AUTO_TRANSLATE_CHANNELS, emptySet())?.toSet() ?: emptySet()
        set(value) = prefs.edit().putStringSet(KEY_AUTO_TRANSLATE_CHANNELS, value).apply()

    fun toggleAutoTranslate(channelKey: String): Boolean {
        val cur = autoTranslateChannels.toMutableSet()
        val enabled = if (cur.contains(channelKey)) {
            cur.remove(channelKey)
            false
        } else {
            cur.add(channelKey)
            true
        }
        autoTranslateChannels = cur
        return enabled
    }

    var defaultSpeakerOn: Boolean
        get() = prefs.getBoolean(KEY_DEFAULT_SPEAKER, true)
        set(value) = prefs.edit().putBoolean(KEY_DEFAULT_SPEAKER, value).apply()

    /** The settings of the voice calls, as `VoiceChoicesKept` writes them; null while nothing was changed. */
    var voiceChoices: String?
        get() = prefs.getString(KEY_VOICE_CHOICES, null)
        set(value) = prefs.edit().putString(KEY_VOICE_CHOICES, value).apply()

    /** « 360 », « 720 » or « 1080 »; null until one chose. */
    var cameraQuality: String?
        get() = prefs.getString(KEY_CAMERA_QUALITY, null)
        set(value) = prefs.edit().putString(KEY_CAMERA_QUALITY, value).apply()
    var allowVoiceInClips: Boolean
        get() = prefs.getBoolean(KEY_ALLOW_VOICE_IN_CLIPS, true)
        set(value) = prefs.edit().putBoolean(KEY_ALLOW_VOICE_IN_CLIPS, value).apply()

    var lastSpaceSlug: String?
        get() = prefs.getString(KEY_LAST_SPACE, null)
        set(value) = prefs.edit().putString(KEY_LAST_SPACE, value).apply()

    var seenWhatsNewVersion: String
        get() = prefs.getString(KEY_SEEN_WHATS_NEW, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SEEN_WHATS_NEW, value).apply()

    /** When one last sent somewhere from « Send to… »: that account's alone, removed as it signs out. */
    fun sentPlaces(accountId: String): Map<String, Long> =
        prefs.getString("$KEY_SENT_PLACES_PREFIX$accountId", null)?.let { raw -> runCatching { json.decodeFromString<Map<String, Long>>(raw) }.getOrNull() }.orEmpty()

    fun rememberSent(accountId: String, place: String, at: Long) {
        if (accountId.isBlank()) return
        val latest = (sentPlaces(accountId) + (place to at)).entries.sortedByDescending { it.value }.take(SENT_PLACES_MAX).associate { it.key to it.value }
        prefs.edit().putString("$KEY_SENT_PLACES_PREFIX$accountId", json.encodeToString(latest)).apply()
    }

    fun forgetSentPlaces() = prefs.edit().apply { prefs.all.keys.filter { it.startsWith(KEY_SENT_PLACES_PREFIX) }.forEach(::remove) }.apply()

    /** The rules last read there ([rulesStamp]), by [rulesReadKey]: shown again only once they change. */
    fun rulesRead(key: String): String = prefs.getString("$KEY_RULES_READ_PREFIX$key", "").orEmpty()

    fun keepRulesRead(key: String, stamp: String) = prefs.edit().putString("$KEY_RULES_READ_PREFIX$key", stamp).apply()

    /** What one wrote for oneself about a friend: on this phone only, never sent (`src/app/friends/friend-notes.ts`), removed as one signs out. */
    fun friendNote(id: String): String = friendNotes()[id].orEmpty()

    fun setFriendNote(id: String, words: String) =
        prefs.edit().putString(KEY_FRIEND_NOTES, json.encodeToString(withFriendNote(friendNotes(), id, words))).apply()

    fun forgetFriendNotes() = prefs.edit().remove(KEY_FRIEND_NOTES).apply()

    private fun friendNotes(): Map<String, String> =
        prefs.getString(KEY_FRIEND_NOTES, null)?.let { raw -> runCatching { json.decodeFromString<Map<String, String>>(raw) }.getOrNull() }.orEmpty()

    /** The servers' order and folders of the account signed in, removed as it signs out. */
    fun spaceLayout(accountId: String): KeptSpaceLayout {
        val kept = prefs.getString(KEY_SPACE_LAYOUT, null)?.let { raw ->
            runCatching { json.decodeFromString<KeptSpaceLayout>(raw) }.getOrNull()
        }
        return kept?.takeIf { it.account == accountId } ?: KeptSpaceLayout(account = accountId)
    }

    fun setSpaceLayout(value: KeptSpaceLayout?) {
        prefs.edit().apply {
            if (value == null) remove(KEY_SPACE_LAYOUT) else putString(KEY_SPACE_LAYOUT, json.encodeToString(value))
        }.apply()
    }

    var chatStyleView: String
        get() = prefs.getString(KEY_CHAT_STYLE_VIEW, "full") ?: "full"
        set(value) = prefs.edit().putString(KEY_CHAT_STYLE_VIEW, value).apply()

    /** Locally bookmarked third-party self-hosted servers (wiped on sign-out). */
    var savedCustomServers: List<SavedCustomServer>
        get() {
            val raw = prefs.getString(KEY_SAVED_CUSTOM_SERVERS, null) ?: return emptyList()
            val list = runCatching { json.decodeFromString<List<SavedCustomServer>>(raw) }.getOrDefault(emptyList())
            return normalizeCustomServers(list)
        }
        set(value) {
            val clean = normalizeCustomServers(value)
            prefs.edit().apply {
                if (clean.isEmpty()) remove(KEY_SAVED_CUSTOM_SERVERS)
                else putString(KEY_SAVED_CUSTOM_SERVERS, json.encodeToString(clean))
            }.apply()
        }

    /** Locally pinned DM / Group DM targets with opt-in E2EE enabled for `accountId` (anti-downgrade). */
    fun dmE2eePins(accountId: String): Set<String> {
        if (accountId.isBlank()) return emptySet()
        return prefs.getStringSet("$KEY_DM_E2EE_PINS_PREFIX$accountId", emptySet())?.toSet() ?: emptySet()
    }

    fun setDmE2eePins(accountId: String, targets: Set<String>) {
        if (accountId.isBlank()) return
        val key = "$KEY_DM_E2EE_PINS_PREFIX$accountId"
        prefs.edit().apply {
            if (targets.isEmpty()) remove(key) else putStringSet(key, targets.toSet())
        }.apply()
    }

    /** Persisted monotonic DM E2EE toggle timestamp per target (M1 anti-replay). */
    fun dmE2eeToggleTs(accountId: String, targetId: String): Long {
        if (accountId.isBlank() || targetId.isBlank()) return 0L
        val raw = prefs.getString("$KEY_DM_E2EE_TOGGLE_TS_PREFIX$accountId", null) ?: return 0L
        val map = runCatching { json.decodeFromString<Map<String, Long>>(raw) }.getOrNull() ?: return 0L
        return map[targetId] ?: 0L
    }

    fun recordDmE2eeToggleTs(accountId: String, targetId: String, ts: Long) {
        if (accountId.isBlank() || targetId.isBlank() || ts <= 0L) return
        val key = "$KEY_DM_E2EE_TOGGLE_TS_PREFIX$accountId"
        val cur = prefs.getString(key, null)?.let {
            runCatching { json.decodeFromString<Map<String, Long>>(it) }.getOrNull()
        }?.toMutableMap() ?: mutableMapOf()
        if (ts > (cur[targetId] ?: 0L)) {
            cur[targetId] = ts
            prefs.edit().putString(key, json.encodeToString(cur.toMap())).apply()
        }
    }

    /** Client-pinned encrypted private channel IDs per server origin (anti-downgrade). */
    fun pinnedEncryptedChannels(serverBase: String): Set<String> {
        val norm = serverBase.trim().lowercase().trimEnd('/')
        if (norm.isBlank()) return emptySet()
        return prefs.getStringSet("$KEY_ENC_CHANNELS_PREFIX$norm", emptySet())?.toSet() ?: emptySet()
    }

    fun pinEncryptedChannels(serverBase: String, ids: Collection<String>) {
        val norm = serverBase.trim().lowercase().trimEnd('/')
        val clean = ids.filter { it.isNotBlank() }
        if (norm.isBlank() || clean.isEmpty()) return
        val key = "$KEY_ENC_CHANNELS_PREFIX$norm"
        val next = (prefs.getStringSet(key, emptySet())?.toSet() ?: emptySet()) + clean
        prefs.edit().putStringSet(key, next).apply()
    }

    /**
     * Returns a 32-byte per-account E2EE local storage sealing key (base64) wrapped at rest by a
     * non-exportable AES-256-GCM key inside `AndroidKeyStore`.
     */
    /** Read-only lookup of an existing per-account E2EE storage key (never creates or rotates keys). */
    fun readE2eeStorageKeyB64(ownerId: String): String? {
        if (ownerId.isBlank()) return null
        val existing = prefs.getString("$KEY_E2EE_WRAPPED_STORAGE_PREFIX$ownerId", null)
        if (existing.isNullOrBlank()) return null
        return runCatching {
            val master = getOrCreateKeystoreMasterKey()
            decryptWrappedStorageKey(master, existing)
        }.getOrNull()
    }

    private fun decryptWrappedStorageKey(master: SecretKey, wrappedB64: String): String? = runCatching {
        val blob = Base64.decode(wrappedB64, Base64.NO_WRAP)
        if (blob.size > 12) {
            val iv = blob.copyOfRange(0, 12)
            val ct = blob.copyOfRange(12, blob.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, master, GCMParameterSpec(128, iv))
            val raw = cipher.doFinal(ct)
            if (raw.size == 32) Base64.encodeToString(raw, Base64.NO_WRAP) else null
        } else null
    }.getOrNull()

    fun getOrCreateE2eeStorageKeyB64(ownerId: String): String? {
        if (ownerId.isBlank()) return null
        return runCatching {
            val master = getOrCreateKeystoreMasterKey()
            val prefKey = "$KEY_E2EE_WRAPPED_STORAGE_PREFIX$ownerId"
            val existing = prefs.getString(prefKey, null)
            if (!existing.isNullOrBlank()) {
                val decoded = decryptWrappedStorageKey(master, existing)
                if (decoded != null) {
                    return@runCatching decoded
                }
                // Fail closed if local encrypted E2EE state already exists on disk (never overwrite
                // an existing device identity on Keystore decryption error). If no local state file
                // exists yet (e.g. fresh install / OS Keystore reset before first use), safely rotate.
                val hasStateFiles = File(appFilesDir, E2EE_FILES)
                    .listFiles()
                    ?.any { it.isFile && it.name.endsWith(".json") } == true
                if (hasStateFiles) {
                    return@runCatching null
                }
            }
            val fresh = ByteArray(32).also { SecureRandom().nextBytes(it) }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, master)
            val iv = cipher.iv
            val ct = cipher.doFinal(fresh)
            val combined = ByteArray(iv.size + ct.size)
            System.arraycopy(iv, 0, combined, 0, iv.size)
            System.arraycopy(ct, 0, combined, iv.size, ct.size)
            prefs.edit().putString(prefKey, Base64.encodeToString(combined, Base64.NO_WRAP)).apply()
            Base64.encodeToString(fresh, Base64.NO_WRAP)
        }.getOrNull()
    }

    /** The accounts whose key is still on this phone: signed in now, or whose session ended by itself. */
    fun e2eeKeyOwners(): Set<String> =
        prefs.all.keys.filter { it.startsWith(KEY_E2EE_WRAPPED_STORAGE_PREFIX) }.map { it.removePrefix(KEY_E2EE_WRAPPED_STORAGE_PREFIX) }.toSet()

    fun clearE2eeStorageKey(ownerId: String) {
        if (ownerId.isBlank()) return
        prefs.edit()
            .remove("$KEY_E2EE_WRAPPED_STORAGE_PREFIX$ownerId")
            .remove("$KEY_DM_E2EE_PINS_PREFIX$ownerId")
            .remove("$KEY_DM_E2EE_TOGGLE_TS_PREFIX$ownerId")
            .apply()
    }

    private fun getOrCreateKeystoreMasterKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getKey(KEYSTORE_E2EE_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEYSTORE_E2EE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEYSTORE_E2EE_ALIAS = "rooftop_e2ee_storage_wrap_v1"
        private const val KEY_E2EE_WRAPPED_STORAGE_PREFIX = "e2ee_wrapped_storage_key:"
        private const val KEY_DM_E2EE_PINS_PREFIX = "e2ee_dm_pins:"
        private const val KEY_DM_E2EE_TOGGLE_TS_PREFIX = "e2ee_dm_toggle_ts:"
        private const val KEY_ENC_CHANNELS_PREFIX = "e2ee_enc_channels:"
        const val LEGACY_SHELL_DONE = 99
        private const val KEY_LEGACY_SHELL = "legacy_shell_reads"
        private const val PREFS_NAME = "rooftop_native_prefs"
        private const val KEY_COOKIE = "session_cookie"
        private const val KEY_LOBBY_GUIDE_HIDDEN = "lobby_guide_hidden"
        private const val KEY_PALETTE = "palette_id"
        private const val KEY_AMBIANCE = "ambiance_id"
        private const val KEY_FONT_SCALE = "font_scale"
        private const val KEY_LANG = "ui_lang"
        private const val KEY_RECENT_EMAILS = "remembered_emails"
        /** Every address typed, kept without a word until the sign-in asked: not taken over. */
        private const val KEY_UNASKED_EMAILS = "recent_emails"
        private const val KEY_FEEDBACK_DRAFT = "feedback_draft"
        private const val KEY_FRIEND_NOTES = "friend_notes"
        private const val KEY_DRAFT_TRANSLATE_LANGS = "draft_translate_langs"
        private const val KEY_HEARD_VOICES = "heard_voices"
        private const val KEY_SOUND_FAVORITES = "sound_favorites"
        private const val KEY_ENTRANCE_SOUND = "entrance_sound"
        private const val KEY_SOUND_VOLUME = "sound_volume"
        private const val KEY_TRANSLATE_LANG = "translate_target_lang"
        private const val KEY_RECENT_TRANSLATE_LANGS = "recent_translate_langs"
        private const val KEY_TRANSLATE_ON = "translate_on"
        private const val KEY_AUTO_TRANSLATE_CHANNELS = "auto_translate_channels"
        private const val KEY_DEFAULT_SPEAKER = "default_speaker"
        private const val KEY_CAMERA_QUALITY = "camera_quality"
        private const val KEY_VOICE_CHOICES = "voice_choices"
        private const val KEY_ALLOW_VOICE_IN_CLIPS = "allow_voice_in_clips"
        private const val KEY_LAST_SPACE = "last_space_slug"
        private const val KEY_SEEN_WHATS_NEW = "seen_whats_new"
        private const val KEY_RULES_READ_PREFIX = "rules_read:"
        private const val KEY_SENT_PLACES_PREFIX = "sent_places:"
        private const val SENT_PLACES_MAX = 12
        private const val KEY_SPACE_LAYOUT = "space_layout"
        private const val KEY_CHAT_STYLE_VIEW = "chat_style_view"
        private const val KEY_SAVED_CUSTOM_SERVERS = "saved_custom_servers"
        private const val KEY_HOME_CATCHUP_HIDDEN_SERVERS = "home_catchup_hidden_servers"
        const val HOME_CATCHUP_HIDDEN_MAX = 128

        fun normalizeHiddenCatchupServers(raw: Collection<String>): List<String> {
            val seen = LinkedHashSet<String>()
            val out = ArrayList<String>()
            for (entry in raw) {
                val slug = entry.trim().lowercase()
                if (slug.isEmpty() || !seen.add(slug)) continue
                out.add(slug)
                if (out.size >= HOME_CATCHUP_HIDDEN_MAX) break
            }
            return out
        }

        fun defaultDeviceLang(loc: Locale = Locale.getDefault()): String {
            return when (loc.language.lowercase()) {
                "fr" -> "fr"
                "es" -> if (loc.country.isBlank() || loc.country.equals("ES", ignoreCase = true)) "es" else "es-419"
                "de" -> "de"
                "ja" -> "ja"
                "pt" -> if (loc.country.equals("PT", ignoreCase = true)) "pt-PT" else "pt"
                "zh" -> if (
                    loc.script.equals("Hant", ignoreCase = true) ||
                    loc.country.uppercase() in setOf("TW", "HK", "MO")
                ) "zh-TW" else "zh-CN"
                "ar" -> "ar"
                else -> "en"
            }
        }
    }
}

const val FRIEND_NOTE_MAX = 200

/** Trimmed, and an empty one is no note. */
internal fun withFriendNote(notes: Map<String, String>, id: String, words: String): Map<String, String> {
    val clean = words.trim().take(FRIEND_NOTE_MAX)
    return if (clean.isEmpty()) notes - id else notes + (id to clean)
}
