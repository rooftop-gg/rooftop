package gg.rooftop.Rooftop

import androidx.test.ext.junit.runners.AndroidJUnit4
import gg.rooftop.Rooftop.core.crypto.NativeVoiceCall
import gg.rooftop.Rooftop.core.crypto.VoiceCallAct
import gg.rooftop.Rooftop.core.crypto.VoiceCallHandle
import gg.rooftop.Rooftop.core.crypto.VoiceEpochKeys
import gg.rooftop.Rooftop.core.crypto.decodeStandardBase64
import gg.rooftop.Rooftop.core.crypto.voiceMlsScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The encryption of a call as it is in the app's own library, on a phone: two people end up with the same keys. */
@RunWith(AndroidJUnit4::class)
class VoiceCallAndroidTest {
    private fun VoiceCallHandle.tell(at: Long, event: String): List<VoiceCallAct> {
        val acts = feed(at, Json.parseToJsonElement(event).jsonObject).acts
        return acts + acts.filter { it.act == "keys" }.flatMap { feed(at, Json.parseToJsonElement("""{"on":"installed","seq":${it.seq},"ok":true}""").jsonObject).acts }
    }

    private fun List<VoiceCallAct>.sent(): JsonObject = first { it.act == "send" }.op!!
    private fun List<VoiceCallAct>.keys(): VoiceEpochKeys = first { it.act == "keys" }.snapshot!!
    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content

    @Test
    fun twoPeopleEndUpWithTheSameKeys() {
        assertTrue("librooftop_crypto.so must load on Android", NativeVoiceCall.isLoaded)
        val scope = voiceMlsScope("https://hub.rooftop.gg/", "hub.lounge")
        VoiceCallHandle("m-alice", scope, required = true).use { alice ->
            VoiceCallHandle("m-bob", scope, required = true).use { bob ->
                alice.tell(0, """{"on":"start"}""")
                val asks = bob.tell(0, """{"on":"start"}""").sent()
                alice.tell(10, """{"on":"server","op":{"op":"state","epoch":0,"committer":"m-alice","inGroup":["m-alice"]}}""")
                val commit = alice.tell(20, """{"on":"server","op":{"op":"pending","id":"m-bob","keyPackage":"${asks.text("keyPackage")}"}}""").sent()
                val bobs = bob.tell(30, """{"on":"server","op":{"op":"welcome","epoch":1,"welcome":"${commit.text("welcome")}","from":"m-alice"}}""")
                val alices = alice.tell(30, """{"on":"server","op":{"op":"commit_ack","epoch":1}}""")
                assertEquals(alices.keys(), bobs.keys())
                assertEquals(listOf("m-alice", "m-bob"), bobs.keys().sender_keys.map { it.identity }.sorted())
                assertEquals(32, decodeStandardBase64(bobs.keys().sender_keys[0].key_b64).size)
                assertEquals("active", bobs.last { it.act == "status" }.status!!.state.status)
            }
        }
    }
}
