// Promptly's browser on the emulator, with pages this test serves on the phone itself: opening
// and leaving pages, tabs that outlive the process, what a private tab leaves behind, downloads,
// site questions, bookmarks out of the vault, and the real autofill service and Credential Manager
// filling in its pages.
package org.promptly.sync.browser

import android.app.ActivityManager
import android.content.Intent
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.passwords.Harness
import org.promptly.sync.passwords.Harness.ctx
import org.promptly.sync.passwords.Harness.device
import org.promptly.sync.passwords.Harness.has
import org.promptly.sync.passwords.Harness.waitFor
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.LoginUrl
import org.promptly.sync.passwords.core.PasskeyPin
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.newBody
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

@RunWith(AndroidJUnit4::class)
class BrowserE2ETest {
    private val pages = mapOf(
        "/" to "<title>Garden</title><h1>Tomatoes</h1><a href='/two'>Second</a> <a href='/file.bin'>Seeds</a>",
        "/two" to "<title>Second page</title><h1>Beans</h1>",
        "/login" to """<title>Sign in</title><form action="/done" method="post"><input id="user" name="user" autocomplete="username"><input id="pass" name="pass" type="password" autocomplete="current-password"><button id="go">Sign in</button></form>
            <p id="echo">has nothing</p><script>oninput=()=>{echo.textContent='has '+user.value+' / '+pass.value.length}</script>""",
        "/done" to "<title>Welcome</title><h1>Signed in</h1>",
        "/where" to "<title>Where</title><p id=o>asking</p><script>navigator.geolocation.getCurrentPosition(()=>o.textContent='found',e=>o.textContent='refused '+e.code)</script>",
        "/zoom" to "<title>Zoom</title><p id=o style='height:60vh'>Small print</p><script>visualViewport.onresize=()=>{if(visualViewport.scale>1.3)fetch('/bigger')}</script>",
        "/passkey" to """<title>Passkey</title><button id="make">Make one</button><button id="use">Use one</button><p id="o">ready</p><script>
            const r=()=>crypto.getRandomValues(new Uint8Array(32));
            make.onclick=async()=>{try{const c=await navigator.credentials.create({publicKey:{rp:{id:'localhost',name:'Garden'},user:{id:r(),name:'ana',displayName:'Ana'},challenge:r(),pubKeyCredParams:[{type:'public-key',alg:-7}],authenticatorSelection:{residentKey:'required',userVerification:'required'}}});const d=JSON.parse(new TextDecoder().decode(c.response.clientDataJSON));o.textContent='made for '+d.origin}catch(e){o.textContent='failed '+e.name}};
            use.onclick=async()=>{try{const c=await navigator.credentials.get({publicKey:{rpId:'localhost',challenge:r(),userVerification:'required'}});const d=JSON.parse(new TextDecoder().decode(c.response.clientDataJSON));o.textContent='used on '+d.origin}catch(e){o.textContent='failed '+e.name}};</script>""",
    )
    private val asked = CopyOnWriteArrayList<String>()
    private lateinit var server: ServerSocket
    private val at get() = "http://localhost:${server.localPort}"
    private lateinit var client: VaultClient

    private fun serve() {
        server = ServerSocket(0, 16, InetAddress.getByName("localhost"))
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val c = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) {
                    runCatching {
                        val r = c.getInputStream().bufferedReader()
                        val path = r.readLine().split(' ')[1]
                        var length = 0
                        while (true) r.readLine().let { l -> if (l.isNullOrEmpty()) return@let null; if (l.startsWith("content-length:", true)) length = l.substringAfter(':').trim().toInt(); l } ?: break
                        repeat(length) { r.read() }
                        asked += path
                        val file = path == "/file.bin"
                        val body = if (file) ByteArray(300_000) { 1 } else pages[path]?.let { "<!doctype html><meta name=viewport content='width=device-width'>$it".toByteArray() }
                        val head = "HTTP/1.1 ${if (body == null) "404 No" else "200 OK"}\r\nContent-Type: ${if (file) "application/octet-stream" else "text/html; charset=utf-8"}\r\nContent-Length: ${body?.size ?: 0}\r\n${if (file) "Content-Disposition: attachment; filename=\"seed list.bin\"\r\n" else ""}Connection: close\r\n\r\n"
                        c.getOutputStream().run {
                            write(head.toByteArray())
                            if (body != null) write(body)
                            flush()
                        }
                    }
                    runCatching { c.close() }
                }
            }
        }
    }

    private fun browser() = ctx.getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty().filter { it.processName.endsWith(":browser") }.map { it.pid }

    /** As Android does when it needs the memory: no goodbye. */
    private fun kill() {
        browser().forEach { android.os.Process.killProcess(it) }
        val end = System.currentTimeMillis() + 5000
        while (browser().isNotEmpty() && System.currentTimeMillis() < end) Thread.sleep(100)
    }

    private fun open(path: String, text: String) {
        ctx.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(at + path)).setClass(ctx, BrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        waitFor(By.textContains(text), 40_000)
    }

    private fun front() = ctx.startActivity(Intent(ctx, BrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    private fun press(desc: String) = waitFor(By.desc(desc)).click()

    /** A finger on a field of the page. UI Automator's own click is lost now and then while the
     *  keyboard moves the page's window. */
    private fun field(id: String) {
        Thread.sleep(700)
        val c = waitFor(By.res(id)).visibleCenter
        Harness.shell("input tap ${c.x} ${c.y}")
        Thread.sleep(700)
    }

    private fun choose(text: String) = waitFor(By.text(text)).click()

    @Before fun setUp() {
        client = Harness.seedOffline()
        Pw.prefs.lockOnScreenOff = false
        kill()
        // A fresh browser each time, but for the engine's own folder, which takes a while to make.
        java.io.File(ctx.filesDir, "browser").deleteRecursively()
        ctx.deleteDatabase("browser.db")
        ctx.getSharedPreferences("browser", 0).edit().clear().commit()
        serve()
    }

    @After fun tearDown() {
        runCatching { server.close() }
        Harness.setAutofill(false)
        provider(false)
        Harness.home()
        kill()
    }

    /** Any site can open promptly://browser. Only Promptly's own page, by its key, is listened to. */
    @Test fun anotherSiteCanOnlyBringTheBrowserForward() {
        val prefs = ctx.getSharedPreferences("promptly", 0)
        val before = prefs.getString("page_location_key", null)
        try {
            open("/", "Tomatoes")
            // Made after the browser's process read that file, as on a new phone.
            prefs.edit().putString("page_location_key", "k".repeat(43)).commit()
            fun link(q: String) {
                Harness.home()
                ctx.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse("promptly://browser?$q")).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                waitFor(By.textContains("Tomatoes"), 20_000)
                Thread.sleep(1000)
            }
            link("side=projects&projects=1&at=/logout")
            assertFalse(has(By.text("Projects"), 1000))
            link("side=projects&projects=1&at=/logout&key=" + "x".repeat(43))
            assertFalse(has(By.text("Projects"), 1000))
            link("side=promptly&projects=1&at=/chat/7&key=" + "k".repeat(43))
            waitFor(By.text("Projects"))
            link("side=promptly&projects=0&at=/logout")
            waitFor(By.text("Projects"))
        } finally {
            prefs.edit().putString("page_location_key", before).commit()
        }
    }

    @Test fun aPageOpensAndBackGoesBack() {
        open("/", "Tomatoes")
        choose("Second")
        waitFor(By.text("Beans"))
        device.pressBack()
        waitFor(By.text("Tomatoes"))
    }

    @Test fun tabsAreThereAgainAfterTheProcessWasKilled() {
        open("/", "Tomatoes")
        open("/two", "Beans")
        waitFor(By.desc("Tabs: 2 open"))
        Harness.home()
        Thread.sleep(1500)
        kill()
        assertTrue("the browser still runs", browser().isEmpty())
        front()
        waitFor(By.desc("Tabs: 2 open"), 30_000)
        waitFor(By.text("Beans"), 30_000)
    }

    @Test fun twoFingersMakeAPageBigger() {
        open("/zoom", "Small print")
        waitFor(By.res("o")).pinchOpen(0.3f)
        val end = System.currentTimeMillis() + 10_000
        while ("/bigger" !in asked && System.currentTimeMillis() < end) Thread.sleep(100)
        assertTrue("/bigger" in asked)
    }

    /** The clock over a dark browser stays light, also after the phone was turned. */
    @Test fun theClockCanBeReadAfterTurning() {
        fun light() = Harness.shell("dumpsys window windows").substringAfter("BrowserActivity}:").substringBefore("Window #").contains("LIGHT_STATUS_BARS")
        try {
            Harness.shell("cmd uimode night no")
            open("/", "Tomatoes")
            Thread.sleep(1000)
            assertTrue(light())
            Harness.shell("cmd uimode night yes")
            Thread.sleep(2000)
            assertFalse(light())
            device.setOrientationLeft()
            Thread.sleep(2000)
            assertFalse(light())
        } finally {
            device.setOrientationNatural()
            device.unfreezeRotation()
            Harness.shell("cmd uimode night no")
        }
    }

    @Test fun aClosedTabComesBackWithUndo() {
        open("/", "Tomatoes")
        open("/two", "Beans")
        press("Tabs: 2 open")
        waitFor(By.descStartsWith("Close Second page")).click()
        assertTrue(Harness.gone(By.descStartsWith("Close Second page")))
        choose("Undo")
        waitFor(By.descStartsWith("Close Second page"))
    }

    @Test fun aPrivateTabLeavesNothing() {
        open("/", "Tomatoes")
        press("Menu")
        choose("New private tab")
        waitFor(By.text("Private tab"))
        press("Search or type an address")
        waitFor(By.focused(true).clazz("android.widget.EditText")).text = "$at/two"
        device.pressEnter()
        waitFor(By.text("Beans"), 30_000)
        press("Menu")
        choose("History")
        waitFor(By.textContains("Garden"))
        val known = android.database.sqlite.SQLiteDatabase.openDatabase(ctx.getDatabasePath("browser.db").path, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY).use { db ->
            db.rawQuery("SELECT url FROM history", null).use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }
        }
        assertEquals(listOf("$at/"), known)
        val kept = java.io.File(ctx.filesDir, "browser").walk().filter { it.isFile }.any { "/two" in runCatching { it.readText() }.getOrDefault("") }
        assertFalse("a private address is on the disk", kept)
    }

    @Test fun aDownloadIsAskedAboutAndThenListed() {
        open("/", "Tomatoes")
        choose("Seeds")
        choose("Download")
        waitFor(By.textContains("seed list"), 20_000)
        press("Menu")
        choose("Downloads")
        waitFor(By.textContains("seed list"))
    }

    @Test fun locationIsRefusedWithoutAQuestion() {
        open("/where", "refused 1")
    }

    @Test fun bookmarksComeOutOfTheVaultOnceItIsUnlocked() {
        mark("root:bar", 1024.0, "Kept page", "$at/two")
        val folder = mark("root:bar", 2048.0, "Trip", null)
        mark(folder, 1024.0, "In the folder", "$at/")
        // What isn't a web page is never offered, however it got there.
        mark("root:bar", 4096.0, "Trick", "javascript:alert(1)")
        client.lock()
        open("/", "Tomatoes")
        press("Menu")
        choose("Bookmarks")
        Harness.fill("master-password", Harness.MASTER)
        Harness.tap("unlock")
        waitFor(By.text("Kept page"), 30_000)
        assertFalse(has(By.text("Trick"), 500))
        choose("Trip")
        waitFor(By.text("In the folder"))
        device.pressBack()
        choose("Kept page")
        waitFor(By.text("Beans"), 20_000)
    }

    @Test fun aStarredPageGoesIntoTheVault() {
        open("/two", "Beans")
        press("Menu")
        choose("Bookmark")
        waitFor(By.text("Bookmarked"), 20_000)
        val made = client.allItems(includeSystem = true).single { it.body.kind == "bookmark" }
        assertEquals("Second page", made.body.title)
        val b = made.body["bookmark"] as JsonObject
        assertEquals("$at/two", (b["url"] as JsonPrimitive).content)
        assertEquals("root:bar", (b["parent"] as JsonPrimitive).content)
        assertEquals(client.personalVaultId(), made.vaultId)
    }

    @Test fun aSavedLoginIsFilledInItsPageAndNowhereElse() {
        Harness.setAutofill(true)
        client.saveNew(client.personalVaultId(), newBody("login", "Garden login").withText("username", "ana-garden").withText("password", "pw-Garden-1!").withUrls(listOf(LoginUrl(at))))
        client.saveNew(client.personalVaultId(), newBody("login", "Other login").withText("username", "ana-other").withText("password", "pw-Other-1!").withUrls(listOf(LoginUrl("https://other.example"))))
        Harness.rebuildIndex()
        open("/login", "has")
        waitFor(By.res("user")).click()
        Harness.waitSuggestion("Garden login")
        assertFalse(has(By.text("Other login"), 800))
        Harness.pick("Garden login")
        waitFor(By.text("has ana-garden / 12"), 15_000)
    }

    @Test fun aNewLoginIsOfferedToBeSaved() {
        Harness.setAutofill(true)
        Pw.prefs.neverSave = emptySet()
        open("/login", "has")
        field("user")
        Harness.waitSuggestion("Search Passwords")
        Harness.shell("input text ben-new")
        field("pass")
        Harness.shell("input text pw-New-1!")
        waitFor(By.text("has ben-new / 9"))
        field("go")
        assertNotNull(waitFor(By.res("android:id/autofill_save_yes"), 15_000))
    }

    @Test fun aPasskeyIsMadeAndUsedForThePagesOwnAddress() {
        assumeTrue(Build.VERSION.SDK_INT >= 34)
        provider(true)
        PasskeyPin.save(client, PasskeyPin.make("482913"))
        open("/passkey", "ready")
        choose("Make one")
        passkey("made for $at")
        choose("Use one")
        passkey("used on $at")
    }

    // ---- What the tests above are made of

    private fun mark(parent: String, pos: Double, title: String, url: String?): String = client.saveNew(
        client.personalVaultId(), newBody("bookmark", title, "bookmark" to buildJsonObject {
            put("parent", parent)
            put("pos", pos)
            if (url != null) put("url", url)
        }),
    ).id

    private fun provider(on: Boolean) {
        if (Build.VERSION.SDK_INT < 34) return
        for (k in listOf("credential_service", "credential_service_primary")) Harness.shell(if (on) "settings put secure $k ${Harness.CREDENTIAL}" else "settings delete secure $k")
    }

    /** Through the system's sheet and our own confirmation, whichever of them come. */
    private fun passkey(end: String) {
        val until = System.currentTimeMillis() + 60_000
        while (System.currentTimeMillis() < until) {
            if (device.hasObject(By.text(end))) return
            device.findObject(By.textStartsWith("failed "))?.let { throw AssertionError(it.text) }
            val pin = device.findObject(By.res("passkey-pin"))
            if (pin != null) {
                pin.text = "482913"
                device.findObject(By.res("passkey-pin-go"))?.click()
            } else (device.findObject(By.text("Continue")) ?: device.findObject(By.text("Create")) ?: device.findObject(By.text("Save")))?.click()
            Thread.sleep(700)
        }
        throw AssertionError("No answer. Window: ${Harness.dumpWindow()}")
    }
}
