package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.core.model.CatchupServerSummary
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.FrontInfo
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.storage.CachedDmsSnapshot
import gg.rooftop.Rooftop.core.storage.CachedHomeSnapshot
import gg.rooftop.Rooftop.core.storage.CachedSpaceSnapshot
import gg.rooftop.Rooftop.core.storage.LocalCacheCipher
import gg.rooftop.Rooftop.core.storage.LocalDiskCache
import gg.rooftop.Rooftop.core.storage.mergeChannelHistory
import gg.rooftop.Rooftop.core.storage.mergeDmNotes
import gg.rooftop.Rooftop.core.storage.deltaSyncCursor
import gg.rooftop.Rooftop.core.storage.shouldUseDeltaSync
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class LocalDiskCacheTest {

    private val dir: File = Files.createTempDirectory("rooftop-cache-test").toFile()

    @After
    fun tearDown() {
        dir.deleteRecursively()
    }

    private class TestAesGcmCipher : LocalCacheCipher {
        private val key = SecretKeySpec(ByteArray(32) { (it + 7).toByte() }, "AES")
        private val rng = SecureRandom()

        override fun seal(plaintext: ByteArray): ByteArray {
            val iv = ByteArray(12).also { rng.nextBytes(it) }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
            val ct = cipher.doFinal(plaintext)
            return ByteArray(iv.size + ct.size).also { out ->
                System.arraycopy(iv, 0, out, 0, iv.size)
                System.arraycopy(ct, 0, out, iv.size, ct.size)
            }
        }

        override fun open(sealed: ByteArray): ByteArray {
            require(sealed.size > 12)
            val iv = sealed.copyOfRange(0, 12)
            val ct = sealed.copyOfRange(12, sealed.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            return cipher.doFinal(ct)
        }
    }

    private class FailingCipher : LocalCacheCipher {
        override fun seal(plaintext: ByteArray): ByteArray = throw IllegalStateException("Keystore unavailable")
        override fun open(sealed: ByteArray): ByteArray = throw IllegalStateException("Keystore unavailable")
    }

    private fun sampleE2eeEnvelope(ct: String = "Y3Q=") = buildJsonObject {
        put("v", 1)
        put("suite", "mls-xwing-dm-v1")
        put("epoch", 5L)
        put("sender_device", "dev-1")
        put("iv_b64", "aXY=")
        put("ct_b64", ct)
        put("sig_b64", "c2ln")
    }

    @Test
    fun roundTripsEncryptedHomeSpaceDmsAndDraftsWithZeroPlaintextOrRawCookieOnDisk() {
        val now = 1_750_000_000_000L
        val cipher = TestAesGcmCipher()
        val cache = LocalDiskCache(dir, cipher) { now }
        val rawCookie = "rooftop_sess=super-secret-session-token-12345"
        val accountKey = LocalDiskCache.accountKeyFor(rawCookie)
        val origin = "https://new.rooftop.gg"

        assertEquals(64, accountKey.length)
        assertFalse(accountKey.contains("super-secret"))

        val home = CachedHomeSnapshot(
            account = AccountInfo(signedIn = true, name = "Alice", email = "alice@example.com"),
            frontInfo = FrontInfo(places = "rooftop.gg"),
            meAccountId = "acc-1",
            spaces = listOf(SpaceEntry(slug = "hub", name = "Rooftop Hub")),
            friends = listOf(Person(id = "f-1", name = "Bob", online = true)),
            dmE2eeTargets = setOf("f-1"),
        )
        assertTrue(cache.saveHome(accountKey, origin, home))

        val plainMsg = ChatMessage(id = 1L, channel = "ch-1", author = "m-1", name = "Alice", text = "public hello", at = now - 2000L)
        val e2eeMsg = ChatMessage(
            id = 2L,
            channel = "ch-1",
            author = "m-1",
            name = "Alice",
            text = "ultra secret e2ee channel message",
            at = now - 1000L,
            files = listOf(FileRef(id = "enc-file-1", name = "secret.pdf", encrypted = true)),
            persona = MessagePersona(id = "p-1", name = "Shadow"),
            e2ee = sampleE2eeEnvelope(),
        )
        val space = CachedSpaceSnapshot(
            slug = "hub",
            baseUrl = "https://hub.rooftop.gg",
            meMemberId = "m-1",
            info = ServerInfo(name = "Rooftop Hub"),
            channels = listOf(Channel(id = "ch-1", name = "general")),
            members = listOf(Member(id = "m-1", name = "Alice", online = true)),
            messagesByChannel = mapOf("ch-1" to listOf(plainMsg, e2eeMsg)),
            hasMoreByChannel = mapOf("ch-1" to false),
        )
        assertTrue(cache.saveSpace(accountKey, origin, space))

        val plainNote = DirectNote(id = 10L, from = "f-1", text = "hey bob", at = now - 1500L)
        val e2eeNote = DirectNote(
            id = 11L,
            from = "f-1",
            text = "top secret dm plaintext",
            at = now - 500L,
            files = listOf(FileRef(id = "dm-file-1", name = "keys.txt", encrypted = true)),
            persona = MessagePersona(id = "p-2", name = "SecretPersona"),
            e2ee = sampleE2eeEnvelope(),
        )
        assertTrue(cache.saveDms(accountKey, origin, CachedDmsSnapshot(dmNotes = mapOf("f-1" to listOf(plainNote, e2eeNote)))))
        assertTrue(cache.saveDrafts(accountKey, origin, mapOf("ch:hub:ch-1" to "draft reply text")))

        val cacheFolder = File(dir, LocalDiskCache.CACHE_DIR)
        assertTrue(cacheFolder.isDirectory)
        val files = cacheFolder.listFiles().orEmpty()
        assertTrue("No .tmp files must remain after atomic rename", files.none { it.name.endsWith(".tmp") })
        for (f in files) {
            val raw = f.readBytes().toString(Charsets.ISO_8859_1)
            assertFalse("Ciphertext must not leak raw cookie", raw.contains("super-secret-session-token"))
            assertFalse("Ciphertext must not leak plaintext message", raw.contains("public hello"))
            assertFalse("Ciphertext must not leak E2EE plaintext", raw.contains("ultra secret e2ee"))
            assertFalse("Ciphertext must not leak E2EE DM plaintext", raw.contains("top secret dm plaintext"))
            assertFalse("Ciphertext must not leak draft", raw.contains("draft reply text"))
        }

        // Reload and verify defense-in-depth E2EE plaintext stripping even after AES-GCM open!
        val reloadedHome = cache.loadHome(accountKey, origin)
        assertNotNull(reloadedHome)
        assertEquals("Alice", reloadedHome!!.account.name)
        assertEquals("acc-1", reloadedHome.meAccountId)
        assertEquals(setOf("f-1"), reloadedHome.dmE2eeTargets)

        val reloadedSpace = cache.loadSpace(accountKey, origin, "hub")
        assertNotNull(reloadedSpace)
        val chMsgs = reloadedSpace!!.messagesByChannel["ch-1"]!!
        assertEquals(2, chMsgs.size)
        assertEquals("public hello", chMsgs[0].text)
        assertEquals("E2EE channel message text must be stripped on disk", "", chMsgs[1].text)
        assertTrue("E2EE channel message files must be stripped on disk", chMsgs[1].files.isEmpty())
        assertNull("E2EE channel message persona must be stripped on disk", chMsgs[1].persona)
        assertNotNull("E2EE wire envelope must be preserved for offline re-decryption", chMsgs[1].e2ee)

        val reloadedDms = cache.loadDms(accountKey, origin)
        assertNotNull(reloadedDms)
        val dmList = reloadedDms!!.dmNotes["f-1"]!!
        assertEquals(2, dmList.size)
        assertEquals("hey bob", dmList[0].text)
        assertEquals("E2EE DM note text must be stripped on disk", "", dmList[1].text)
        assertTrue("E2EE DM note files must be stripped on disk", dmList[1].files.isEmpty())
        assertNull("E2EE DM note persona must be stripped on disk", dmList[1].persona)
        assertNotNull("E2EE wire envelope must be preserved for offline re-decryption", dmList[1].e2ee)

        assertEquals(mapOf("ch:hub:ch-1" to "draft reply text"), cache.loadDrafts(accountKey, origin))
    }

    @Test
    fun failClosedCipherWritesZeroFilesAndZeroPlaintext() {
        val cache = LocalDiskCache(dir, FailingCipher()) { 1_750_000_000_000L }
        val key = LocalDiskCache.accountKeyFor("cookie-1")
        val origin = "https://new.rooftop.gg"

        assertFalse(cache.saveHome(key, origin, CachedHomeSnapshot(account = AccountInfo(signedIn = true, name = "A"))))
        assertFalse(cache.saveSpace(key, origin, CachedSpaceSnapshot(slug = "hub", baseUrl = "https://hub.rooftop.gg")))
        assertFalse(cache.saveDms(key, origin, CachedDmsSnapshot(dmNotes = mapOf("u1" to listOf(DirectNote(1L, "u1", "secret"))))))
        assertFalse(cache.saveDrafts(key, origin, mapOf("dm:u1" to "secret draft")))

        val cacheFolder = File(dir, LocalDiskCache.CACHE_DIR)
        assertTrue("No cache files must exist when cipher fails", cacheFolder.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun isolatesByAccountKeyOriginAnd30DayTtl() {
        var now = 1_750_000_000_000L
        val cache = LocalDiskCache(dir, TestAesGcmCipher()) { now }
        val keyA = LocalDiskCache.accountKeyFor("cookie-user-a")
        val keyB = LocalDiskCache.accountKeyFor("cookie-user-b")
        val prodOrigin = "https://new.rooftop.gg"
        val devOrigin = "http://127.0.0.1:4100"

        assertNotEquals(keyA, keyB)
        assertTrue(cache.saveHome(keyA, prodOrigin, CachedHomeSnapshot(account = AccountInfo(signedIn = true, name = "UserA"))))
        assertTrue(cache.saveDrafts(keyA, prodOrigin, mapOf("dm:u1" to "a-draft")))

        // Different account cannot read A's cache.
        assertNull(cache.loadHome(keyB, prodOrigin))
        assertEquals(emptyMap<String, String>(), cache.loadDrafts(keyB, prodOrigin))

        // Different origin cannot read prod's cache.
        assertNull(cache.loadHome(keyA, devOrigin))
        assertEquals(emptyMap<String, String>(), cache.loadDrafts(keyA, devOrigin))

        // Trailing slash / case differences in same origin normalize cleanly.
        assertNotNull(cache.loadHome(keyA, "HTTPS://NEW.ROOFTOP.GG/"))

        // Advance past 30 days -> expired cache returns null / empty.
        now += LocalDiskCache.MAX_AGE_MS + 1L
        assertNull(cache.loadHome(keyA, prodOrigin))
        assertEquals(emptyMap<String, String>(), cache.loadDrafts(keyA, prodOrigin))
    }

    @Test
    fun enforcesSpaceLruAndChannelMessageMemberDmDraftBounds() {
        var now = 1_750_000_000_000L
        val cache = LocalDiskCache(dir, TestAesGcmCipher()) { now }
        val key = LocalDiskCache.accountKeyFor("cookie-bounds")
        val origin = "https://new.rooftop.gg"

        // Save 20 spaces (s1..s20), touch s1 so s2 becomes LRU, then save s21..s23 -> s2, s3, s4 evicted; s1 survives!
        for (i in 1..20) {
            now += 10L
            assertTrue(cache.saveSpace(key, origin, CachedSpaceSnapshot(slug = "s$i", baseUrl = "https://s$i.rooftop.gg")))
        }
        assertNotNull("Touching s1 promotes it in LRU", cache.loadSpace(key, origin, "s1"))
        for (i in 21..23) {
            now += 10L
            assertTrue(cache.saveSpace(key, origin, CachedSpaceSnapshot(slug = "s$i", baseUrl = "https://s$i.rooftop.gg")))
        }
        assertNotNull("Recently accessed s1 must survive LRU eviction", cache.loadSpace(key, origin, "s1"))
        assertNull("Oldest unused s2 must be evicted", cache.loadSpace(key, origin, "s2"))
        assertNull("s3 must be evicted", cache.loadSpace(key, origin, "s3"))
        assertNull("s4 must be evicted", cache.loadSpace(key, origin, "s4"))
        assertNotNull("s5 must survive", cache.loadSpace(key, origin, "s5"))
        assertNotNull("s23 must survive", cache.loadSpace(key, origin, "s23"))

        // Bound channels (35 -> 30), messages per channel (70 -> 50 + hasMore=true), and members (600 -> 500 prioritizing me + online).
        val channels = (1..35).map { Channel(id = "ch-$it", name = "c$it") }
        val msgsByCh = (1..35).associate { c ->
            "ch-$c" to (1..70).map { m ->
                ChatMessage(id = m.toLong(), channel = "ch-$c", author = "u1", text = "m-$m", at = c * 10_000L + m)
            }
        }
        val members = (1..600).map { i ->
            Member(id = "m-$i", name = "User$i", online = i > 550)
        }
        val bigSpace = CachedSpaceSnapshot(
            slug = "big",
            baseUrl = "https://big.rooftop.gg",
            meMemberId = "m-1",
            channels = channels,
            members = members,
            messagesByChannel = msgsByCh,
            hasMoreByChannel = mapOf("ch-35" to false),
        )
        assertTrue(cache.saveSpace(key, origin, bigSpace))
        val loadedBig = cache.loadSpace(key, origin, "big")!!
        assertEquals(LocalDiskCache.MAX_MEMBERS_PER_SPACE, loadedBig.members.size)
        assertTrue("Self member must be retained", loadedBig.members.any { it.id == "m-1" })
        assertTrue("Online members must be retained", loadedBig.members.any { it.id == "m-600" })
        assertEquals(LocalDiskCache.MAX_CHANNELS_PER_SPACE, loadedBig.messagesByChannel.size)
        assertTrue("Most recent channel ch-35 kept", loadedBig.messagesByChannel.containsKey("ch-35"))
        assertFalse("Oldest channel ch-1 evicted", loadedBig.messagesByChannel.containsKey("ch-1"))
        val ch35 = loadedBig.messagesByChannel["ch-35"]!!
        assertEquals(LocalDiskCache.MAX_MSGS_PER_CONV, ch35.size)
        assertEquals(21L, ch35.first().id)
        assertEquals(70L, ch35.last().id)
        assertEquals(true, loadedBig.hasMoreByChannel["ch-35"])

        // Bound DMs (35 -> 30, 65 msgs -> last 50 + hasMore=true).
        val dmMap = (1..35).associate { d ->
            "dm-$d" to (1..65).map { m ->
                DirectNote(id = m.toLong(), from = "dm-$d", text = "note-$m", at = d * 10_000L + m)
            }
        }
        assertTrue(cache.saveDms(key, origin, CachedDmsSnapshot(dmNotes = dmMap, dmHasMore = mapOf("dm-35" to false))))
        val loadedDms = cache.loadDms(key, origin)!!
        assertEquals(LocalDiskCache.MAX_DMS, loadedDms.dmNotes.size)
        assertTrue(loadedDms.dmNotes.containsKey("dm-35"))
        assertFalse(loadedDms.dmNotes.containsKey("dm-1"))
        assertEquals(50, loadedDms.dmNotes["dm-35"]!!.size)
        assertEquals(16L, loadedDms.dmNotes["dm-35"]!!.first().id)
        assertEquals(65L, loadedDms.dmNotes["dm-35"]!!.last().id)
        assertEquals(true, loadedDms.dmHasMore["dm-35"])

        // Bound drafts (60 -> 50, 5000 chars -> 4000 chars).
        val drafts = LinkedHashMap<String, String>()
        for (i in 1..60) drafts["k-$i"] = if (i == 60) "a".repeat(5000) else "v-$i"
        assertTrue(cache.saveDrafts(key, origin, drafts))
        val loadedDrafts = cache.loadDrafts(key, origin)
        assertEquals(LocalDiskCache.MAX_DRAFTS, loadedDrafts.size)
        assertEquals(LocalDiskCache.MAX_DRAFT_CHARS, loadedDrafts["k-60"]?.length)
        assertFalse(loadedDrafts.containsKey("k-1"))
    }

    @Test
    fun corruptTamperedRecoveryAndClearOnLogout() {
        val now = 1_750_000_000_000L
        val cache = LocalDiskCache(dir, TestAesGcmCipher()) { now }
        val key = LocalDiskCache.accountKeyFor("cookie-corrupt")
        val origin = "https://new.rooftop.gg"

        assertTrue(cache.saveHome(key, origin, CachedHomeSnapshot(account = AccountInfo(signedIn = true, name = "A"))))
        val homeFile = File(File(dir, LocalDiskCache.CACHE_DIR), LocalDiskCache.HOME_FILE)
        assertTrue(homeFile.isFile)

        // Flip last byte (GCM tag tamper) -> safe null recovery.
        val bytes = homeFile.readBytes()
        bytes[bytes.lastIndex] = (bytes[bytes.lastIndex].toInt() xor 0xFF).toByte()
        homeFile.writeBytes(bytes)
        assertNull(cache.loadHome(key, origin))

        // Truncated bytes -> safe null recovery.
        homeFile.writeBytes(byteArrayOf(1, 2, 3))
        assertNull(cache.loadHome(key, origin))

        // Save again, then verify clear() removes the entire rooftop-cache directory.
        assertTrue(cache.saveHome(key, origin, CachedHomeSnapshot(account = AccountInfo(signedIn = true, name = "A"))))
        assertTrue(cache.saveDrafts(key, origin, mapOf("dm:u1" to "hello")))
        cache.clear()
        assertFalse(File(dir, LocalDiskCache.CACHE_DIR).exists())
        assertNull(cache.loadHome(key, origin))
        assertEquals(emptyMap<String, String>(), cache.loadDrafts(key, origin))
    }

    @Test
    fun deltaSyncFreshnessAndHistoryMergePreserveDecryptedE2eeForSameEnvelopeOnly() {
        val now = 1_750_000_000_000L
        assertTrue(shouldUseDeltaSync(cachedCount = 10, lastSyncedAtMs = now - 60_000L, nowMs = now))
        assertFalse(shouldUseDeltaSync(cachedCount = 0, lastSyncedAtMs = now - 1_000L, nowMs = now))
        assertFalse(shouldUseDeltaSync(cachedCount = 10, lastSyncedAtMs = null, nowMs = now))
        assertFalse(shouldUseDeltaSync(cachedCount = 10, lastSyncedAtMs = now - LocalDiskCache.FRESH_DELTA_WINDOW_MS, nowMs = now))

        val env1 = sampleE2eeEnvelope("Y3Qx")
        val env2 = sampleE2eeEnvelope("Y3Qy")
        val cachedDecrypted = ChatMessage(id = 10L, channel = "c1", author = "u1", text = "decrypted secret", e2ee = env1, edited = 100L)
        val existing = listOf(
            ChatMessage(id = 5L, channel = "c1", author = "u1", text = "five"),
            cachedDecrypted,
        )

        // Delta append (`after = 10L`): preserves existing + appends sorted deduped new messages.
        val delta = mergeChannelHistory(
            existing = existing,
            incoming = listOf(ChatMessage(id = 12L, channel = "c1", author = "u2", text = "twelve")),
            before = null,
            after = 10L,
        )
        assertEquals(listOf(5L, 10L, 12L), delta.map { it.id })

        // Latest-page refresh: transiently unreadable E2EE with SAME (id, edited, e2ee) keeps decrypted text.
        val transientUnreadable = ChatMessage(
            id = 10L,
            channel = "c1",
            author = "u1",
            text = "",
            e2ee = env1,
            edited = 100L,
            e2eeUnreadableReason = "syncing",
        )
        val reconciledSame = mergeChannelHistory(existing, listOf(transientUnreadable), before = null, after = null)
        assertEquals(1, reconciledSame.size)
        assertEquals("decrypted secret", reconciledSame[0].text)
        assertNull(reconciledSame[0].e2eeUnreadableReason)

        // Latest-page refresh: unreadable E2EE with DIFFERENT envelope/edit timestamp MUST NOT keep stale pre-edit text!
        val editedUnreadable = transientUnreadable.copy(e2ee = env2, edited = 200L)
        val reconciledEdited = mergeChannelHistory(existing, listOf(editedUnreadable), before = null, after = null)
        assertEquals("", reconciledEdited[0].text)
        assertEquals("syncing", reconciledEdited[0].e2eeUnreadableReason)

        // Same E2EE preservation + delta merge for DirectNotes.
        val existingNotes = listOf(
            DirectNote(id = 20L, from = "f1", text = "dm secret", e2ee = env1, edited = 50L),
        )
        val deltaNotes = mergeDmNotes(
            existing = existingNotes,
            incoming = listOf(DirectNote(id = 21L, from = "f1", text = "newer dm")),
            before = null,
            after = 20L,
        )
        assertEquals(listOf(20L, 21L), deltaNotes.map { it.id })

        val failedNoteRefresh = DirectNote(id = 20L, from = "f1", text = "", e2ee = env1, edited = 50L, e2eeUnreadableReason = "syncing")
        val mergedNotes = mergeDmNotes(existingNotes, listOf(failedNoteRefresh), before = null, after = null)
        assertEquals("dm secret", mergedNotes[0].text)
        assertNull(mergedNotes[0].e2eeUnreadableReason)
    }


    @Test
    fun deltaSyncCursorRequiresContiguousWatermarkAndNeverUsesRawPushedTail() {
        val now = 1_700_000_000_000L
        assertNull(deltaSyncCursor(cachedCount = 3, syncedId = null, lastSyncedAtMs = now - 5_000L, nowMs = now, isLiveSynced = false))
        assertNull(deltaSyncCursor(cachedCount = 3, syncedId = 0L, lastSyncedAtMs = now - 5_000L, nowMs = now, isLiveSynced = false))
        assertEquals(6540L, deltaSyncCursor(cachedCount = 3, syncedId = 6540L, lastSyncedAtMs = now - 60_000L, nowMs = now, isLiveSynced = false))
        assertNull(deltaSyncCursor(cachedCount = 3, syncedId = 6540L, lastSyncedAtMs = now - LocalDiskCache.FRESH_DELTA_WINDOW_MS - 1L, nowMs = now, isLiveSynced = false))
        assertEquals(6625L, deltaSyncCursor(cachedCount = 4, syncedId = 6625L, lastSyncedAtMs = now - LocalDiskCache.FRESH_DELTA_WINDOW_MS - 1L, nowMs = now, isLiveSynced = true))
        val existingWithPush = listOf(
            ChatMessage(id = 6539L, channel = "wow", author = "u1", text = "a"),
            ChatMessage(id = 6540L, channel = "wow", author = "u1", text = "b"),
            ChatMessage(id = 6625L, channel = "wow", author = "u1", text = "live"),
        )
        val backfilled = mergeChannelHistory(
            existing = existingWithPush,
            incoming = listOf(
                ChatMessage(id = 6588L, channel = "wow", author = "m1", text = "lundi"),
                ChatMessage(id = 6589L, channel = "wow", author = "m1", text = "deep"),
                ChatMessage(id = 6625L, channel = "wow", author = "u1", text = "live"),
            ),
            before = null,
            after = 6540L,
        )
        assertEquals(listOf(6539L, 6540L, 6588L, 6589L, 6625L), backfilled.map { it.id })

        // Stale older (`before`) page after a fresh page replaced the window MUST be dropped without leaving a gap.
        val freshWindow = listOf(
            ChatMessage(id = 200L, channel = "wow", author = "u1", text = "m200"),
            ChatMessage(id = 201L, channel = "wow", author = "u1", text = "m201"),
        )
        val staleOlder = mergeChannelHistory(
            existing = freshWindow,
            incoming = listOf(ChatMessage(id = 40L, channel = "wow", author = "u1", text = "old")),
            before = 50L,
            after = null,
        )
        assertEquals(listOf(200L, 201L), staleOlder.map { it.id })

        val freshDmWindow = listOf(
            DirectNote(id = 200L, from = "f1", text = "n200"),
            DirectNote(id = 201L, from = "f1", text = "n201"),
        )
        val staleOlderDm = mergeDmNotes(
            existing = freshDmWindow,
            incoming = listOf(DirectNote(id = 40L, from = "f1", text = "old")),
            before = 50L,
            after = null,
        )
        assertEquals(listOf(200L, 201L), staleOlderDm.map { it.id })

        // Verify CachedHomeSnapshot persists catchupServers across cold restarts.
        val cache = LocalDiskCache(dir, TestAesGcmCipher())
        val snap = CachedHomeSnapshot(
            catchupServers = listOf(CatchupServerSummary(slug = "squad", name = "Squad", icon = "ic1", unread = 4, mentions = 1, liveCount = 2)),
        )
        assertTrue(cache.saveHome("acct-srv", "https://rooftop.gg", snap))
        val loaded = cache.loadHome("acct-srv", "https://rooftop.gg")
        assertEquals(snap.catchupServers, loaded?.catchupServers)
    }
}
