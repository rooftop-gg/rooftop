package gg.rooftop.Rooftop.core.crypto

import android.content.Context
import gg.rooftop.Rooftop.core.model.PublicKeyJwk
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/**
 * Persistent ECDSA P-256 device identity for Rooftop server handshakes (`/ws` challenge -> hello).
 *
 * Exports the uncompressed JWK `(x, y)` 32-byte coordinates in unpadded base64url and signs server
 * nonces in IEEE P1363 raw 64-byte `(r || s)` base64url format, matching `server/place/keys.ts`
 * (`crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' })`) byte-for-byte.
 */
class DeviceIdentity private constructor(
    private val privateKey: PrivateKey,
    val publicKey: PublicKeyJwk,
) {
    /** Sign a server challenge nonce in IEEE P1363 raw `(r || s)` unpadded base64url format. */
    fun signNonce(nonce: String): String {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey)
        signer.update(nonce.toByteArray(Charsets.UTF_8))
        val der = signer.sign()
        val raw = derToP1363(der, 32)
        return encodeBase64Url(raw)
    }

    companion object {
        private const val PREFS_NAME = "rooftop_device_identity"
        private const val KEY_PRIV = "p256_pkcs8"
        private const val KEY_PUB = "p256_x509"

        fun loadOrCreate(context: Context): DeviceIdentity {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val privB64 = prefs.getString(KEY_PRIV, null)
            val pubB64 = prefs.getString(KEY_PUB, null)
            if (privB64 != null && pubB64 != null) {
                runCatching {
                    val kf = KeyFactory.getInstance("EC")
                    val priv = kf.generatePrivate(PKCS8EncodedKeySpec(decodeBase64Url(privB64)))
                    val pub = kf.generatePublic(X509EncodedKeySpec(decodeBase64Url(pubB64))) as ECPublicKey
                    return DeviceIdentity(priv, toJwk(pub))
                }
            }
            val kp = generateKeyPair()
            val pub = kp.public as ECPublicKey
            prefs.edit()
                .putString(KEY_PRIV, encodeBase64Url(kp.private.encoded))
                .putString(KEY_PUB, encodeBase64Url(pub.encoded))
                .apply()
            return DeviceIdentity(kp.private, toJwk(pub))
        }

        fun generateEphemeral(): DeviceIdentity {
            val kp = generateKeyPair()
            return DeviceIdentity(kp.private, toJwk(kp.public as ECPublicKey))
        }

        private fun generateKeyPair(): KeyPair {
            val kpg = KeyPairGenerator.getInstance("EC")
            kpg.initialize(ECGenParameterSpec("secp256r1"))
            return kpg.generateKeyPair()
        }

        private fun toJwk(pub: ECPublicKey): PublicKeyJwk {
            val x = bigIntToFixedBytes(pub.w.affineX, 32)
            val y = bigIntToFixedBytes(pub.w.affineY, 32)
            return PublicKeyJwk(
                kty = "EC",
                crv = "P-256",
                x = encodeBase64Url(x),
                y = encodeBase64Url(y),
            )
        }

        internal fun bigIntToFixedBytes(value: BigInteger, size: Int): ByteArray {
            val raw = value.toByteArray()
            val out = ByteArray(size)
            if (raw.size == size) {
                System.arraycopy(raw, 0, out, 0, size)
            } else if (raw.size > size) {
                // Strip leading sign byte(s)
                System.arraycopy(raw, raw.size - size, out, 0, size)
            } else {
                System.arraycopy(raw, 0, out, size - raw.size, raw.size)
            }
            return out
        }

        /** Convert ASN.1 DER ECDSA signature (`SEQUENCE { INTEGER r, INTEGER s }`) to IEEE P1363 `(r || s)`. */
        internal fun derToP1363(der: ByteArray, componentLen: Int): ByteArray {
            require(der.size >= 8 && der[0] == 0x30.toByte()) { "Invalid DER ECDSA signature" }
            var idx = 1
            val seqLenByte = der[idx++].toInt() and 0xFF
            if (seqLenByte and 0x80 != 0) {
                val lenBytes = seqLenByte and 0x7F
                idx += lenBytes
            }
            require(der[idx++] == 0x02.toByte()) { "Missing DER INTEGER for r" }
            val rLen = der[idx++].toInt() and 0xFF
            val rBytes = der.copyOfRange(idx, idx + rLen)
            idx += rLen
            require(der[idx++] == 0x02.toByte()) { "Missing DER INTEGER for s" }
            val sLen = der[idx++].toInt() and 0xFF
            val sBytes = der.copyOfRange(idx, idx + sLen)

            val out = ByteArray(componentLen * 2)
            copyComponent(rBytes, out, 0, componentLen)
            copyComponent(sBytes, out, componentLen, componentLen)
            return out
        }

        private fun copyComponent(src: ByteArray, dst: ByteArray, dstOffset: Int, len: Int) {
            var start = 0
            while (start < src.size - 1 && src[start] == 0.toByte()) start++
            val actualLen = src.size - start
            require(actualLen <= len) { "ECDSA component overflow: $actualLen > $len" }
            System.arraycopy(src, start, dst, dstOffset + (len - actualLen), actualLen)
        }

        internal fun encodeBase64Url(bytes: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

        internal fun decodeBase64Url(s: String): ByteArray =
            Base64.getUrlDecoder().decode(s)
    }
}
