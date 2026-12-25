// Tabs between a person's own devices, the phone's part: what is written and read. The contract is
// app/docs/browser-sync.md, and its reference frontend/src/passwords/core/tablink.ts. Its own key,
// made from the personal vault's, which opens these records and nothing else.
package org.promptly.sync.passwords.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import okhttp3.CacheControl
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

data class LinkTab(val url: String, val title: String)
data class LinkGroup(val name: String, val colour: String)
data class SentTabsRecord(val from: String, val at: Long, val tabs: List<LinkTab>, val group: LinkGroup? = null)
data class OpenTab(val url: String, val title: String, val used: Long, val pinned: Boolean, val group: Int?)
data class OpenTabsRecord(val name: String, val at: Long, val tabs: List<OpenTab>, val groups: List<LinkGroup>, val left: Int)
data class LinkDevice(val id: String, val name: String, val kind: String, val ready: Boolean, val lastSeenAt: String?, val current: Boolean)
class SentBlob(val id: String, val blob: String)
class LinkLook(val me: String, val devices: List<LinkDevice>, val sent: List<SentBlob>, val more: Boolean)
class OpenBlob(val device: String, val blob: String, val updatedAt: String?)

object TabLink {
    const val INFO = "promptly-pw/v1/browser-tabs"
    private const val FIELD = "browser-tabs"
    const val MAX_TABS = 50
    const val MAX_TITLE = 512
    const val MAX_URL = 4096
    /** Less the padding's own bytes, as what is padded must fit the server's 64 KiB. */
    const val MAX_SENT = 64 * 1024 - 4

    /** Ids go into addresses and into what is authenticated: only what the contract calls one. */
    private val ID = Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    fun isId(s: String?): Boolean = s != null && ID.matches(s)

    fun key(personalVaultKey: ByteArray, personalVaultId: String): ByteArray = Primitives.hkdf(personalVaultKey, utf8(personalVaultId), INFO)

    fun ad(vault: String, kind: String, device: String, slot: String): ByteArray = aad(vault, "$kind:$device:$slot", FIELD)

    fun seal(key: ByteArray, vault: String, kind: String, device: String, slot: String, value: JsonElement): String =
        b64u(seal(key, pad(utf8(value.toString())), ad(vault, kind, device, slot)))

    /** Null for anything that doesn't open or isn't what it should be: never an error to show. */
    fun open(key: ByteArray, vault: String, kind: String, device: String, slot: String, blob: String): JsonObject? = runCatching {
        Json.parseToJsonElement(String(unpad(open(key, fromB64u(blob), ad(vault, kind, device, slot))), Charsets.UTF_8)) as? JsonObject
    }.getOrNull()

    /** Spelled out: the parser makes an address of "https:example" too. */
    private val START = Regex("^https?://[^/\\\\]", RegexOption.IGNORE_CASE)

    private fun web(url: String): HttpUrl? = if (url.length > MAX_URL || !START.containsMatchIn(url) || url.any { it <= ' ' }) null else url.toHttpUrlOrNull()

    /** http or https with a host, and nothing else. Looked at before every opening, though it came
     *  from the person's own device. */
    fun isWeb(url: String): Boolean = web(url) != null

    /** What may leave this phone: a page of the web, and no address with a name or password in it. */
    fun mayLeave(url: String?): Boolean = url?.let { web(it) }?.let { it.username.isEmpty() && it.password.isEmpty() } == true

    private fun JsonObject.text(k: String, max: Int): String = ((this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "").filter { !it.isISOControl() }.take(max)
    private fun JsonObject.num(k: String): Long = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }?.toLong() ?: 0
    private fun JsonObject.list(k: String): List<JsonObject> = (this[k] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
    private fun first(o: JsonObject) = o.num("v") == 1L
    private fun group(o: JsonObject) = LinkGroup(o.text("name", 60), o.text("colour", 20))
    private fun address(o: JsonObject): String? = (o["url"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { isWeb(it) }

    fun sent(o: JsonObject?): SentTabsRecord? {
        if (o == null || !first(o)) return null
        val tabs = o.list("tabs").mapNotNull { t -> address(t)?.let { LinkTab(it, t.text("title", MAX_TITLE)) } }.take(MAX_TABS)
        if (tabs.isEmpty()) return null
        return SentTabsRecord(o.text("from", 60), o.num("at"), tabs, (o["group"] as? JsonObject)?.let { group(it) })
    }

    fun json(s: SentTabsRecord): JsonObject = buildJsonObject {
        put("v", 1)
        put("from", s.from)
        put("at", s.at)
        put("tabs", buildJsonArray { s.tabs.forEach { t -> add(buildJsonObject { put("url", t.url); put("title", t.title.take(MAX_TITLE)) }) } })
        s.group?.let { put("group", buildJsonObject { put("name", it.name); put("colour", it.colour) }) }
    }

    fun opened(o: JsonObject?): OpenTabsRecord? {
        if (o == null || !first(o)) return null
        val groups = o.list("groups").map { group(it) }
        val tabs = o.list("tabs").mapNotNull { t ->
            val url = address(t) ?: return@mapNotNull null
            val g = (t["group"] as? JsonPrimitive)?.takeIf { !it.isString }?.contentOrNull?.toIntOrNull()?.takeIf { it in groups.indices }
            OpenTab(url, t.text("title", MAX_TITLE), t.num("used"), (t["pinned"] as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true, g)
        }
        return OpenTabsRecord(o.text("name", 60), o.num("at"), tabs, groups, o.num("left").coerceIn(0, 100_000).toInt())
    }
}

/** `/api/browser-sync`. The device's own token and nothing else: no vault session, so it works
 *  while the vault is locked. */
class TabLinkApi(private val server: String, private val token: String, client: OkHttpClient? = null) {
    private val http = client ?: shared

    private fun ask(method: String, path: String, body: JsonElement? = null): JsonObject? {
        val b = Request.Builder().url("$server/api/browser-sync$path").cacheControl(CacheControl.Builder().noStore().noCache().build())
            .header("Authorization", "Bearer $token").method(method, body?.toString()?.toRequestBody(JSON))
        val res = try {
            http.newCall(b.build()).execute()
        } catch (e: IOException) {
            throw OfflineError(e)
        }
        return res.use { r ->
            if (r.code == 204) return null
            val text = try {
                r.body.string()
            } catch (e: IOException) {
                throw OfflineError(e)
            }
            val o = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()
            if (!r.isSuccessful) throw ApiError(r.code, (o?.get("detail") as? JsonPrimitive)?.contentOrNull, r.header("Retry-After")?.toIntOrNull()?.takeIf { it > 0 })
            o
        }
    }

    fun me(install: String?) {
        ask("PUT", "/me", buildJsonObject { put("kind", "phone"); if (!install.isNullOrEmpty()) put("install", install) })
    }

    /** Without what computers share between them: a phone doesn't read that. */
    fun look(): LinkLook {
        val o = ask("GET", "?since=9007199254740991") ?: throw ApiError(502, null)
        fun JsonObject.s(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull
        fun JsonObject.on(k: String) = s(k) == "true"
        return LinkLook(
            o.s("me")?.takeIf { TabLink.isId(it) } ?: throw ApiError(502, null),
            (o["devices"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().filter { TabLink.isId(it.s("id")) }
                .map { LinkDevice(it.s("id")!!, it.s("name").orEmpty().take(120), it.s("kind").orEmpty(), it.on("ready"), it.s("last_seen_at"), it.on("current")) },
            (o["sent"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().filter { TabLink.isId(it.s("id")) }.map { SentBlob(it.s("id")!!, it.s("blob").orEmpty()) },
            o.on("more"),
        )
    }

    fun send(id: String, target: String, blob: String) {
        ask("POST", "/sent", buildJsonObject { put("id", id); put("target", target); put("blob", blob) })
    }

    fun received(id: String) {
        ask("DELETE", "/sent/$id")
    }

    fun open(): List<OpenBlob> = (ask("GET", "/open")?.get("open") as? JsonArray).orEmpty().filterIsInstance<JsonObject>().mapNotNull { o ->
        fun s(k: String) = (o[k] as? JsonPrimitive)?.contentOrNull
        val device = s("device")?.takeIf { TabLink.isId(it) } ?: return@mapNotNull null
        OpenBlob(device, s("blob") ?: return@mapNotNull null, s("updated_at"))
    }

    private companion object {
        val JSON = "application/json".toMediaType()
        val shared: OkHttpClient by lazy {
            OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).callTimeout(30, TimeUnit.SECONDS)
                // A redirect would carry the token somewhere else.
                .followRedirects(false).followSslRedirects(false).build()
        }
    }
}
