// Back in with a trusted person (CRYPTO_SPEC.md section 14): the protocol's own steps, with no
// server and no storage. The Kotlin twin of backin.ts, byte for byte.
package org.promptly.sync.passwords.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant

object BackIn {
    const val WAIT_DAYS = 3
    private const val DAY = 24 * 3600 * 1000L

    class Kit(val keysetBox: ByteArray, val share: ByteArray, val signature: ByteArray)

    private fun boxAad(accountId: String) = aad(accountId, "", "backin_keyset")
    private fun shareAad(accountId: String, trustedId: String) = aad(accountId, "", "backin_share:$trustedId")
    private fun payloadAad(requestId: String) = aad(requestId, "", "backin_payload")

    private fun wrapOf(r: ByteArray): ByteArray = Primitives.hkdf(r, ByteArray(0), "promptly-pw/v1/backin")

    fun shareInput(accountId: String, ownerId: String, trustedId: String, share: ByteArray): ByteArray =
        signingInput("backin_share", listOf(utf8(accountId), utf8(ownerId), utf8(trustedId), share))

    /** On the owner's unlocked device. The two halves: the server gets both and can open neither. */
    fun makeKit(ownerId: String, accountId: String, keyset: Keyset, trustedId: String, trustedX25519: ByteArray, r: ByteArray = randomBytes(32)): Kit {
        val wrap = wrapOf(r)
        val plain = encodeKeyset(keyset)
        try {
            val share = sealTo(trustedX25519, r, shareAad(accountId, trustedId))
            return Kit(seal(wrap, plain, boxAad(accountId)), share, Primitives.ed25519Sign(keyset.ed25519, shareInput(accountId, ownerId, trustedId, share)))
        } finally {
            wrap.fill(0)
            plain.fill(0)
            r.fill(0)
        }
    }

    /** On the trusted person's device. `ownerEd25519` is from its own trust book, never from the
     *  answer the share came in. */
    fun openShare(myId: String, me: Keyset, ownerId: String, accountId: String, ownerEd25519: ByteArray, share: ByteArray, signature: ByteArray): ByteArray {
        check(Primitives.ed25519Verify(signature, shareInput(accountId, ownerId, myId, share), ownerEd25519)) { "That isn't signed by the person it claims to be from" }
        return openSealed(me.x25519, share, shareAad(accountId, myId)).also { check(it.size == 32) { "bad share" } }
    }

    /** The words both people see. The owner's device makes them from the key it made itself. */
    fun words(devicePub: ByteArray, ownerId: String, requestId: String): List<String> =
        wordsFromHash(Primitives.sha256(concat(utf8("promptly-pw/v1/backin-words"), byteArrayOf(0), lp(devicePub), lp(ownerId), lp(requestId))), 6)

    fun sealAnswer(devicePub: ByteArray, requestId: String, r: ByteArray, ownerX25519: String, ownerEd25519: String): ByteArray {
        val said = buildJsonObject {
            put("r", b64u(r))
            put("x25519", ownerX25519)
            put("ed25519", ownerEd25519)
        }.toString()
        return sealTo(devicePub, utf8(said), payloadAad(requestId))
    }

    /** Back on the owner's device. Gives the keyset only if it's the one the trusted person knows. */
    fun openAnswer(deviceSk: ByteArray, requestId: String, accountId: String, payload: ByteArray, keysetBox: ByteArray): Keyset {
        val said = Json.parseToJsonElement(fromUtf8(openSealed(deviceSk, payload, payloadAad(requestId)))) as JsonObject
        val r = fromB64u(said.str("r") ?: throw IllegalStateException("bad answer"))
        val wrap = wrapOf(r)
        val keyset = try {
            decodeKeyset(open(wrap, keysetBox, boxAad(accountId)))
        } finally {
            wrap.fill(0)
            r.fill(0)
        }
        if (b64u(keyset.x25519Pub) != said.str("x25519") || b64u(keyset.ed25519Pub) != said.str("ed25519")) {
            keyset.wipe()
            throw IllegalStateException("These aren't the keys your trusted person knows you by")
        }
        return keyset
    }

    fun kdfText(k: KdfParams): String = "${k.alg}:${k.m}:${k.t}:${k.p}"

    fun finishInput(accountId: String, requestId: String, kdf: KdfParams, salt: ByteArray, authKey: ByteArray, wrapped: ByteArray): ByteArray =
        signingInput("backin_finish", listOf(utf8(accountId), utf8(requestId), utf8(kdfText(kdf)), salt, authKey, wrapped))

    /** `over`: it may be answered, by this device's own clock. `heardLate`: this phone first heard of
     *  it more than a day after the server says it was asked, which is worth saying out loud. */
    data class Wait(val over: Boolean, val heardLate: Boolean, val opensAt: Long)

    fun waitOf(askedAt: String, opensAt: String, firstHeard: Long?, now: Long = System.currentTimeMillis()): Wait {
        val asked = millis(askedAt)
        val said = millis(opensAt)
        // A date nobody can read never opens.
        if (asked == null || said == null) return Wait(over = false, heardLate = true, opensAt = Long.MAX_VALUE)
        // The longer of what the server says and three days, so it can't shorten the wait.
        val at = maxOf(said, asked + WAIT_DAYS * DAY)
        return Wait(now >= at, (firstHeard ?: now) > asked + DAY, at)
    }

    fun millis(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilli() }.recoverCatching { java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
}

/** Someone chosen as a trusted person, or who chose this one. */
data class TrustedRow(
    val id: String,
    val ownerId: String,
    val owner: String,
    val personId: String,
    val person: String,
    /** invited, accepted, ready; `opened` and `ended` are from before (D189). */
    val state: String,
    val openedVaults: List<String>,
)

/** A request to be let back in, as the trusted person's phone sees it. */
data class HelpAsked(
    val id: String,
    val ownerId: String,
    val owner: String,
    val deviceName: String,
    val devicePub: String,
    val askedAt: String,
    val state: String,
    val wait: BackIn.Wait,
    val words: List<String>,
    /** This person agreed to help them, on one of their own devices. */
    val known: Boolean,
    val accountId: String?,
    val share: String?,
    val signature: String?,
)

/** What a device notes for itself, sealed under a key of the personal vault (section 16). */
object DeviceNotes {
    fun key(vaultKey: ByteArray, vaultId: String): ByteArray = Primitives.hkdf(vaultKey, utf8(vaultId), "promptly-pw/v1/device-notes")
}
