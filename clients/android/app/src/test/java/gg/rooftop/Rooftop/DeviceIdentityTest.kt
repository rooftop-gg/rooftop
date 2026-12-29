package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.DeviceIdentity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec

class DeviceIdentityTest {

    @Test
    fun exportsValidP256JwkAndSignsVerifiableP1363Nonce() {
        val id = DeviceIdentity.generateEphemeral()
        val jwk = id.publicKey
        assertEquals("EC", jwk.kty)
        assertEquals("P-256", jwk.crv)

        val xBytes = DeviceIdentity.decodeBase64Url(jwk.x)
        val yBytes = DeviceIdentity.decodeBase64Url(jwk.y)
        assertEquals(32, xBytes.size)
        assertEquals(32, yBytes.size)

        // Sign multiple nonces to exercise leading-zero / sign-bit DER->P1363 normalization
        val params = AlgorithmParameters.getInstance("EC").apply {
            init(ECGenParameterSpec("secp256r1"))
        }
        val ecSpec = params.getParameterSpec(ECParameterSpec::class.java)
        val pubSpec = ECPublicKeySpec(
            ECPoint(BigInteger(1, xBytes), BigInteger(1, yBytes)),
            ecSpec,
        )
        val pubKey = KeyFactory.getInstance("EC").generatePublic(pubSpec)

        repeat(20) { i ->
            val nonce = "rooftop-challenge-nonce-$i-${System.nanoTime()}"
            val sigB64 = id.signNonce(nonce)
            val raw = DeviceIdentity.decodeBase64Url(sigB64)
            assertEquals("P1363 ECDSA P-256 signature must be 64 bytes", 64, raw.size)

            val der = p1363ToDer(raw)
            val verifier = Signature.getInstance("SHA256withECDSA")
            verifier.initVerify(pubKey)
            verifier.update(nonce.toByteArray(Charsets.UTF_8))
            assertTrue("Signature $i must verify against exported JWK public key", verifier.verify(der))
        }
    }

    private fun p1363ToDer(raw: ByteArray): ByteArray {
        val r = BigInteger(1, raw.copyOfRange(0, 32)).toByteArray()
        val s = BigInteger(1, raw.copyOfRange(32, 64)).toByteArray()
        val body = ByteArrayOutputStream().apply {
            write(0x02)
            write(r.size)
            write(r)
            write(0x02)
            write(s.size)
            write(s)
        }.toByteArray()
        return ByteArrayOutputStream().apply {
            write(0x30)
            write(body.size)
            write(body)
        }.toByteArray()
    }
}
