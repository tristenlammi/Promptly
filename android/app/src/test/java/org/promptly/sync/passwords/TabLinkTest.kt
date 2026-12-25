package org.promptly.sync.passwords

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.promptly.sync.passwords.core.LinkGroup
import org.promptly.sync.passwords.core.LinkTab
import org.promptly.sync.passwords.core.SentTabsRecord
import org.promptly.sync.passwords.core.TabLink
import org.promptly.sync.passwords.core.b64u
import org.promptly.sync.passwords.core.fromHex
import org.promptly.sync.passwords.core.hex
import org.promptly.sync.passwords.core.pad
import org.promptly.sync.passwords.core.sealWithNonce
import org.promptly.sync.passwords.core.utf8
import java.io.File

/** The phone against the contract's own vectors, app/docs/browser-sync-vectors.json. */
class TabLinkTest {
    private val v = Json.parseToJsonElement(generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "app/docs/browser-sync-vectors.json") }.first { it.isFile }.readText()) as JsonObject
    private fun JsonObject.s(k: String) = (this[k] as JsonPrimitive).content
    private val vault = v.s("personal_vault_id")
    private val key = TabLink.key(fromHex(v.s("personal_vault_key_hex")), vault)
    private val records = (v["records"] as JsonArray).map { it as JsonObject }

    @Test fun `the key is the one every device makes`() = assertEquals(v.s("tabs_key_hex"), hex(key))

    @Test fun `every record is sealed and opened as the others do`() {
        assertEquals(4, records.size)
        for (r in records) {
            val ad = TabLink.ad(vault, r.s("kind"), r.s("device"), r.s("slot"))
            assertEquals(r.s("what"), r.s("aad_hex"), hex(ad))
            assertEquals(r.s("what"), r.s("blob"), b64u(sealWithNonce(key, fromHex(r.s("nonce_hex")), pad(utf8(r.s("json"))), ad)))
            assertEquals(r.s("what"), Json.parseToJsonElement(r.s("json")), TabLink.open(key, vault, r.s("kind"), r.s("device"), r.s("slot"), r.s("blob")))
        }
    }

    @Test fun `a record opens for its own device, kind, slot, vault and key only`() {
        val r = records[0]
        val other = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
        val blob = r.s("blob")
        assertNull(TabLink.open(key, vault, "sent", other, r.s("slot"), blob))
        assertNull(TabLink.open(key, vault, "open", r.s("device"), r.s("slot"), blob))
        assertNull(TabLink.open(key, vault, "sent", r.s("device"), other, blob))
        assertNull(TabLink.open(key, other, "sent", r.s("device"), r.s("slot"), blob))
        assertNull(TabLink.open(ByteArray(32), vault, "sent", r.s("device"), r.s("slot"), blob))
        assertNull(TabLink.open(key, vault, "sent", r.s("device"), r.s("slot"), "not a blob"))
    }

    @Test fun `what is sent comes out as it went in`() {
        val was = SentTabsRecord("Phone", 1766600000000, listOf(LinkTab("https://example.org/ä?q=1|2", "Grüße"), LinkTab("http://192.168.1.10:8080/", "")), LinkGroup("Trip", "5"))
        val blob = TabLink.seal(key, vault, "sent", "5b0c1f5e-0d1b-4e4f-9a3e-1c2d3e4f5a6b", "0f1e2d3c-4b5a-4968-8776-655443322110", TabLink.json(was))
        assertEquals(was, TabLink.sent(TabLink.open(key, vault, "sent", "5b0c1f5e-0d1b-4e4f-9a3e-1c2d3e4f5a6b", "0f1e2d3c-4b5a-4968-8776-655443322110", blob)))
    }

    @Test fun `only web pages come through`() {
        for (bad in listOf("javascript:alert(1)", "intent://x#Intent;end", "file:///sdcard/a", "content://x/y", "data:text/html,x", "about:blank", "https://", "https:example", " https://example.org", "https://exa mple.org", "httpx://example.org", "market://details", "https://example.org/" + "a".repeat(4096))) assertFalse(bad, TabLink.isWeb(bad))
        for (good in listOf("https://example.org/", "HTTPS://example.org", "http://192.168.1.10:8080/a", "https://[::1]/", "https://bücher.example/ä|b")) assertTrue(good, TabLink.isWeb(good))
        val mixed = Json.parseToJsonElement("""{"v":1,"from":"PC","at":1,"tabs":[{"url":"javascript:alert(1)","title":"x"},{"url":"https://example.org/","title":"A\u0000B"},{"url":7},5]}""") as JsonObject
        assertEquals(listOf(LinkTab("https://example.org/", "AB")), TabLink.sent(mixed)!!.tabs)
        assertNull(TabLink.sent(Json.parseToJsonElement("""{"v":1,"tabs":[{"url":"intent:x"}]}""") as JsonObject))
        assertNull(TabLink.sent(Json.parseToJsonElement("""{"v":2,"tabs":[{"url":"https://example.org/"}]}""") as JsonObject))
    }

    @Test fun `an address with a password in it stays here`() {
        assertFalse(TabLink.mayLeave("https://ana:secret@example.org/"))
        assertFalse(TabLink.mayLeave("https://ana@example.org/"))
        assertFalse(TabLink.mayLeave(null))
        assertFalse(TabLink.mayLeave("about:config"))
        assertTrue(TabLink.mayLeave("https://example.org/a@b"))
    }

    @Test fun `what is open on a computer is read with its groups`() {
        val o = TabLink.opened(Json.parseToJsonElement(records[2].s("json")) as JsonObject)!!
        assertEquals("Kitchen PC", o.name)
        assertEquals(listOf(true, false), o.tabs.map { it.pinned })
        assertEquals(listOf(null, 0), o.tabs.map { it.group })
        val odd = TabLink.opened(Json.parseToJsonElement("""{"v":1,"name":"x","tabs":[{"url":"https://example.org/","group":4,"used":"soon"}],"groups":[],"left":-3}""") as JsonObject)!!
        assertNull(odd.tabs[0].group)
        assertEquals(0, odd.left)
    }

    @Test fun `never more than fifty`() {
        val many = Json.parseToJsonElement("""{"v":1,"from":"PC","at":1,"tabs":[${(1..80).joinToString(",") { """{"url":"https://example.org/$it"}""" }}]}""") as JsonObject
        assertEquals(50, TabLink.sent(many)!!.tabs.size)
        assertArrayEquals(fromHex(v.s("tabs_key_hex")), key)
    }
}
