// Tabs between devices against a real server (scripts/stack.sh): this phone, and a "computer" made
// here from the contract alone. Needs -e tabsServer and -e tabsBearer; skipped without them.
package org.promptly.sync.browser

import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.passwords.Harness
import org.promptly.sync.passwords.Harness.ctx
import org.promptly.sync.passwords.Harness.has
import org.promptly.sync.passwords.Harness.waitFor
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.browser.TabPost
import org.promptly.sync.passwords.core.MemoryKeeper
import org.promptly.sync.passwords.core.MemoryStore
import org.promptly.sync.passwords.core.TabLink
import org.promptly.sync.passwords.core.TabLinkApi
import org.promptly.sync.passwords.core.VaultApi
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.randomUuid
import org.promptly.sync.push.PushPayload

@RunWith(AndroidJUnit4::class)
class SentTabsE2ETest {
    private val args = InstrumentationRegistry.getArguments()
    private val server get() = args.getString("tabsServer").orEmpty()
    private val bearer get() = args.getString("tabsBearer").orEmpty()
    private val http = OkHttpClient()
    private val nm get() = ctx.getSystemService(NotificationManager::class.java)
    private val prefs get() = ctx.getSharedPreferences("pw_tabs", 0)

    private fun raw(method: String, path: String, body: String?, token: String = bearer) {
        val r = http.newCall(Request.Builder().url("$server$path").method(method, (body ?: if (method == "GET" || method == "DELETE") null else "")?.toRequestBody("application/json".toMediaType())).header("Authorization", "Bearer $token").build()).execute()
        r.use { assertTrue("$method $path: ${it.code}", it.isSuccessful) }
    }

    /** As the person does it: the device asks, and a browser that is signed in says yes. */
    private fun connect(name: String): Pair<String, String> {
        val anon = VaultApi(server, { null })
        val c = anon.connectStart(name)
        raw("POST", "/api/passwords/connect/code/${c.code}/approve", null)
        val r = anon.connectPoll(c.id, c.pollSecret)
        return r.token!! to r.deviceId!!
    }

    private fun until(what: String, ms: Long = 20_000, ok: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (ok()) return
            Thread.sleep(150)
        }
        throw AssertionError("Didn't happen: $what")
    }

    private fun json(url: String, title: String) = Json.parseToJsonElement("""{"v":1,"from":"Kitchen PC","at":${System.currentTimeMillis()},"tabs":[{"url":"$url","title":"$title"}]}""") as JsonObject
    private fun push(id: String) = """{"title":"A tab from Kitchen PC","body":"Tap to open it.","category":"sent_tab","tag":"sent-tab-$id","kind":"sent_tab","id":"$id"}""".let { TabPost.arrived(ctx, PushPayload.parse(it), id) }
    private fun note(id: String) = nm.activeNotifications.firstOrNull { it.tag == "sent-tab-$id" }?.notification

    @Test fun tabsGoBothWaysAndEverythingGoesWhenThePhoneIsRemoved() {
        assumeTrue("needs a stack", server.isNotEmpty())
        Harness.clearScreen()
        Harness.home()
        Harness.shell("pm grant org.promptly.app android.permission.POST_NOTIFICATIONS")
        Pw.init(ctx)
        runCatching { Pw.forgetDevice() }
        ctx.deleteDatabase("browser.db")

        // The computer, and the vault made there.
        val (pcToken, pcId) = connect("Kitchen PC")
        val pc = VaultClient(VaultApi(server, { pcToken }), MemoryStore(), MemoryKeeper())
        val secret = pc.setup(Harness.MASTER)
        pc.sync()
        val vault = pc.tabsVault()!!
        val key = pc.tabsKey(vault)
        raw("PUT", "/api/browser-sync/me", """{"kind":"computer","shares":true}""", pcToken)
        val api = TabLinkApi(server, pcToken)

        // The phone opens its vault once, and locks it. From then on it can be sent tabs.
        val (token, phoneId) = connect("Test phone")
        Pw.connect(server, token, phoneId)
        Pw.client()!!.unlock(Harness.MASTER, secret, keepSecret = true)
        Pw.client()!!.sync()
        until("the phone can take tabs") { api.look().devices.any { it.id == phoneId && it.ready && it.kind == "phone" } }
        Pw.lock("test")
        until("the vault is locked") { !Pw.unlocked }
        val kept = prefs.all.values.joinToString(" ")
        assertFalse("the key is in plain", org.promptly.sync.passwords.core.b64u(key) in kept)

        // A tab comes while everything is locked.
        val id = randomUuid()
        fun seal(id: String, url: String, title: String) = TabLink.seal(key, vault.id, "sent", phoneId, id, json(url, title))
        api.send(id, phoneId, seal(id, "http://10.0.2.2:9847/two.html", "Beans and peas"))
        push(id)
        val n = note(id)
        assertNotNull("no notification", n)
        assertEquals("A tab from Kitchen PC", n!!.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Beans and peas", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertEquals(Notification.VISIBILITY_PRIVATE, n.visibility)
        assertEquals("Tap to open it.", n.publicVersion.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertEquals("push_tabs", n.channelId)
        assertFalse("the page is on the disk in plain", "9847" in prefs.all.values.joinToString(" "))
        assertTrue("the server still has it", TabLinkApi(server, token).look().sent.isEmpty())

        // The same one again, as a dishonest server could: nothing.
        nm.cancelAll()
        api.send(id, phoneId, seal(id, "http://10.0.2.2:9847/two.html", "Beans and peas"))
        push(id)
        assertEquals(null, note(id))

        // Not a web page, and one that wasn't sealed for this phone.
        val bad = randomUuid()
        api.send(bad, phoneId, seal(bad, "intent://x#Intent;end", "Trick"))
        val other = randomUuid()
        api.send(other, phoneId, TabLink.seal(key, vault.id, "sent", pcId, other, json("https://example.org/", "Not mine")))
        TabPost.round(ctx)
        assertFalse(nm.activeNotifications.any { it.packageName == ctx.packageName && it.tag?.startsWith("sent-tab") == true })

        // The browser opens, and lists what waits.
        ctx.startActivity(Intent(ctx, BrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        waitFor(By.desc("Menu"), 40_000).click()
        waitFor(By.text("From your other devices"), 15_000).click()
        waitFor(By.text("Beans and peas"), 15_000)

        // What is open on the computer.
        val open = Json.parseToJsonElement("""{"v":1,"name":"PC","at":${System.currentTimeMillis()},"groups":[{"name":"Trip","colour":"5"}],"tabs":[{"url":"https://example.org/","title":"Harbour","pinned":true},{"url":"https://example.org/2","title":"Ferry times","group":0},{"url":"file:///etc/x","title":"No page"}]}""") as JsonObject
        raw("PUT", "/api/browser-sync/open", """{"blob":"${TabLink.seal(key, vault.id, "open", pcId, "", open)}"}""", pcToken)
        waitFor(By.desc("Look again")).click()
        waitFor(By.text("Ferry times"), 20_000)
        assertTrue(has(By.text("Kitchen PC")))
        assertTrue(has(By.text("Trip")))
        assertFalse(has(By.text("No page"), 300))

        // The tab is opened, and one goes back the other way.
        waitFor(By.text("Beans and peas")).click()
        waitFor(By.descStartsWith("Address: 10.0.2.2"), 30_000)
        waitFor(By.desc("Menu")).click()
        waitFor(By.text("Send to another device"), 10_000).click()
        waitFor(By.text("Kitchen PC"), 20_000).click()
        waitFor(By.text("Sent to Kitchen PC"), 15_000)
        val got = api.look().sent.single()
        val r = TabLink.sent(TabLink.open(key, vault.id, "sent", pcId, got.id, got.blob))!!
        assertEquals("Test phone", r.from)
        assertEquals("http://10.0.2.2:9847/two.html", r.tabs.single().url)

        // One that comes while the browser is on the screen is said there.
        // (UI Automator now and then keeps the old line when a new one takes its place.)
        Harness.gone(By.text("Sent to Kitchen PC"), 10_000)
        val live = randomUuid()
        api.send(live, phoneId, seal(live, "http://10.0.2.2:9847/index.html", "Came just now"))
        push(live)
        waitFor(By.text("A tab from Kitchen PC"), 10_000)
        assertEquals(null, note(live))

        // Removed on the computer: the key and the tabs go from the phone.
        assertTrue(prefs.contains("key"))
        raw("DELETE", "/api/passwords/devices/$phoneId", null)
        TabPost.round(ctx)
        assertTrue(prefs.all.toString(), prefs.all.isEmpty())
        Harness.home()
    }
}
