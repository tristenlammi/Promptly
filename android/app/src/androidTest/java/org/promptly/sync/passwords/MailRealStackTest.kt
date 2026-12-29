// The real :8092 stack, with real mail in a throwaway user's Mail: run-passwords-tests.ps1 seeds it
// right before this class, since mail only counts for ten minutes. Chrome is never opened: the browser
// leg of adding the scope is approved through the same API the browser's page calls.
package org.promptly.sync.passwords

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.Store
import org.promptly.sync.passwords.Harness.ctx
import org.promptly.sync.passwords.Harness.has
import org.promptly.sync.passwords.Harness.tap
import org.promptly.sync.passwords.Harness.waitFor
import org.promptly.sync.passwords.core.LoginUrl
import org.promptly.sync.passwords.core.VaultApi
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.newBody
import org.promptly.sync.passwords.ui.PasswordsActivity
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(AndroidJUnit4::class)
class MailRealStackTest {
    private val args get() = InstrumentationRegistry.getArguments()
    private val server get() = args.getString("pwServer") ?: "http://10.0.2.2:8092"
    private val opened = CopyOnWriteArrayList<String>()

    @Before fun setUp() {
        Harness.home()
        Harness.clearScreen()
        Pw.init(ctx)
        runCatching { Pw.forgetDevice() }
        Pw.prefs.lockOnScreenOff = false
        Pw.prefs.setupGuideDone = true
        Links.opener = { _, url -> opened += url }
    }

    @After fun tearDown() {
        Links.opener = null
        Pw.prefs.mailCodes = false
        Store(ctx).account = null
        Harness.shell("am force-stop ${Harness.TEST_BROWSER}")
        Harness.setAutofill(false)
        Harness.home()
    }

    private fun open() {
        ctx.startActivity(Intent(ctx, PasswordsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** A phone connected before email codes, as every one out there was. */
    private fun oldPhone(bearer: String): VaultClient {
        val t = Harness.retrying429 { VaultApi(server, { null }).registerDevice("Bearer $bearer", "Old phone", scopes = listOf("vault")) }
        Pw.connect(server, t.token, t.deviceId)
        val client = Pw.client()!!
        assumeTrue("Needs a fresh user", !Harness.retrying429 { client.api.prelogin() }.exists)
        Harness.retrying429 { client.setup(Harness.MASTER, org.promptly.sync.passwords.core.calibrateKdf(900L)) }
        client.api.confirmKit()
        Pw.touch()
        return client
    }

    private fun waitUntil(what: String, ms: Long = 30_000, check: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (check()) return
            Thread.sleep(250)
        }
        throw AssertionError("$what\nWindow:\n${Harness.dumpWindow()}")
    }

    private fun toggleInSettings() {
        open()
        tap("tab-more", 30_000)
        Harness.scrollTap("open-filling")
        Harness.scrollToTag("mail-codes")
        tap("mail-codes")
        waitFor(By.res("mail-scope"), 20_000)
        Harness.scrollToTag("mail-scope-add")
    }

    /** All of it, for real: refused, offered, connected again with the app password, nothing lost, then a
     *  real seeded message read by the real server, matched here, and filled with a tap. */
    @Test fun anOldPhoneAddsTheScopeThenFillsARealCode() {
        val bearer = args.getString("pwBearer7")
        val user = args.getString("pwAppUser7")
        val app = args.getString("pwAppPassword7")
        assumeTrue("No -e pwBearer7", !bearer.isNullOrEmpty() && !user.isNullOrEmpty() && !app.isNullOrEmpty())
        val client = oldPhone(bearer!!)
        val before = Pw.prefs.deviceId
        val item = client.saveNew(client.personalVaultId(), newBody("login", "Bank").withText("username", "ana").withText("password", "pw-Real-1!").withUrls(listOf(LoginUrl("https://promptlyrealbank.com"))))
        client.sync()
        Harness.retrying429 { assertEquals(403, runCatching { client.api.mailCodes() }.exceptionOrNull().let { (it as org.promptly.sync.passwords.core.ApiError).status }) }

        Store(ctx).account = Store.Account(server, user!!, app!!, "Instrumented test")
        toggleInSettings()
        assertFalse(Pw.prefs.mailCodes)
        Harness.scrollTap("mail-scope-add")
        waitUntil("It's on once the phone has the scope") { Pw.prefs.mailCodes }

        assertTrue("The vault stayed open", client.unlocked)
        assertTrue("A new device", Pw.prefs.deviceId != before)
        val devices = Harness.retrying429 { client.api.devices() }
        assertEquals("The old one's gone, and this is the only one", listOf(Pw.prefs.deviceId), devices.map { it.id })
        assertEquals(listOf("mail_codes", "vault"), devices.single().scopes.sorted())
        assertEquals("And it still syncs", "pw-Real-1!", client.get(item.id)!!.body.password)
        assertFalse(client.sync().offline)
        assertTrue(Harness.retrying429 { client.api.mailCodes() }.isNotEmpty())

        // The real fill, on the seeded sender's own page.
        Harness.home()
        Harness.setAutofill(true)
        Harness.rebuildIndex()
        Harness.launch(Harness.TEST_BROWSER, "WebActivity", "--es url https://promptlyrealbank.com/verify --es form otp")
        Harness.tapWebField("code")
        Harness.suggestion(By.textContains("Code from email")).click()
        val row = waitFor(By.res("mail-code-promptlyrealbank.com"), 20_000)
        // The seeded mail that says it's for this site from somewhere else.
        waitFor(By.res("mail-other-evil.example"))
        assertFalse(has(By.textContains("999111"), 300))
        row.click()
        Harness.waitText("web-user-echo", "730194", 15_000)

        // The real security email, against the real login, and the real label in Mail.
        Harness.home()
        open()
        // Back where it was left, in Settings.
        tap("back", 30_000)
        tap("tab-check", 30_000)
        waitFor(By.res("mail-alerts"), 30_000)
        assertTrue(waitFor(By.res("mail-alert-text")).text.contains("says your password changed"))
        tap("tab-more")
        Harness.scrollTap("open-tools")
        tap("open-generator", 15_000)
        tap("gen-mode-3")
        Harness.scrollToTag("plus-email")
        Harness.fill("plus-email", "ana@example.com")
        Harness.fill("plus-tag", "shop")
        Harness.waitTextRes("gen-output", "ana+shop@example.com")
        Harness.scrollTap("plus-label")
        waitFor(By.res("plus-result"), 20_000)
        assertTrue(has(By.textContains("labelled Plus addresses/shop")))
    }

    /** A real file in the real Files, moved through the real screens. */
    @Test fun aDocumentMovesFromFilesThroughTheScreens() {
        val bearer = args.getString("pwBearer9")
        assumeTrue("No -e pwBearer9", !bearer.isNullOrEmpty())
        val t = Harness.retrying429 { VaultApi(server, { null }).registerDevice("Bearer $bearer", "Docs phone") }
        Pw.connect(server, t.token, t.deviceId)
        val client = Pw.client()!!
        assumeTrue("Needs a fresh user", !Harness.retrying429 { client.api.prelogin() }.exists)
        Harness.retrying429 { client.setup(Harness.MASTER, org.promptly.sync.passwords.core.calibrateKdf(900L)) }
        client.api.confirmKit()
        Pw.touch()
        val scan = "A throwaway scan. ".repeat(4000).toByteArray()
        val upload = MultipartBody.Builder().setType(MultipartBody.FORM).addFormDataPart("file", "licence-scan.txt", scan.toRequestBody("text/plain".toMediaType())).build()
        OkHttpClient().newCall(Request.Builder().url("$server/api/files/").header("Authorization", "Bearer $bearer").post(upload).build()).execute().use { assertTrue(it.body.string(), it.isSuccessful) }
        val doc = client.saveNew(client.personalVaultId(), newBody("document", "Driver licence").withText("expiresOn", "2031-05-01"))
        client.sync()

        open()
        tap("item-Driver licence", 30_000)
        Harness.scrollTap("attachment-from-files")
        waitFor(By.res("files-row-licence-scan.txt"), 20_000)
        Harness.fill("files-search", "nothing called this")
        waitFor(By.res("files-empty"), 15_000)
        Harness.fill("files-search", "LICENCE")
        tap("files-row-licence-scan.txt", 20_000)
        waitFor(By.res("files-moved"), 60_000)
        waitFor(By.res("files-remind-why"))
        assertTrue("It starts from the document's own date", waitFor(By.res("files-remind")).let { box -> box.findObjects(By.textContains("2031")).isNotEmpty() || box.text.orEmpty().contains("2031") })

        // Sealed: the ref's on the item, and it opens again.
        val ref = client.get(doc.id)!!.body.attachments.single()
        assertEquals("licence-scan.txt", ref.name)
        val out = java.io.ByteArrayOutputStream()
        org.promptly.sync.passwords.core.Attachments.download(client.api, doc.vaultId, doc.id, ref, { out.write(it) })
        assertTrue(scan.contentEquals(out.toByteArray()))

        assertEquals("The original's still there until asked", 1, client.api.driveFiles("licence").size)
        tap("files-trash")
        waitFor(By.res("files-trashed"), 20_000)
        assertTrue(client.api.driveFiles("licence").isEmpty())

        // No day, no reminder. Then one from the calendar.
        tap("files-remind-clear")
        assertFalse(waitFor(By.res("files-remind-add")).isEnabled)
        tap("files-remind")
        waitFor(By.res("android", "button1"), 10_000).click()
        tap("files-remind-add")
        waitFor(By.res("files-reminded"), 20_000)
        // The keyboard goes first, here: a Back that lands just after it's gone would leave the item.
        Harness.dismissKeyboard()
        Thread.sleep(1_000)
        tap("files-done")
        waitFor(By.res("attachment-licence-scan.txt"), 15_000)
        Thread.sleep(1_000)

        // The one on the item itself, which then says it's done.
        Harness.scrollTap("reminder-add")
        waitFor(By.res("reminder-set"), 20_000)
        assertTrue(client.get(doc.id)!!.body.bool("remindExpiry"))

        // What happened shows in the log, from the real server.
        Harness.device.pressBack()
        tap("tab-more", 15_000)
        Harness.scrollTap("open-tools")
        Harness.scrollTap("open-activity")
        waitFor(By.text("Vault made"), 20_000)
    }

    /** "Lock after: Leaving": going to the browser locks the vault and takes the screen away, and the
     *  approval still gets collected, with nothing asked of the vault. */
    @Test fun aScopeApprovedWhileTheVaultIsLockedStillArrives() {
        val bearer = args.getString("pwBearer12")
        assumeTrue("No -e pwBearer12", !bearer.isNullOrEmpty())
        val client = oldPhone(bearer!!)
        val before = Pw.prefs.deviceId
        Store(ctx).account = null
        toggleInSettings()
        Harness.scrollTap("mail-scope-add")
        val code = waitFor(By.res("mail-scope-code"), 20_000).text
        Pw.lock("test")
        waitFor(By.res("master-password"), 15_000)
        val req = Request.Builder().url("$server/api/passwords/connect/code/$code/approve").header("Authorization", "Bearer $bearer").post(ByteArray(0).toRequestBody(null)).build()
        OkHttpClient().newCall(req).execute().use { assertEquals(204, it.code) }
        waitUntil("Collected with the vault locked") { org.promptly.sync.passwords.ScopeConnect.state.value == org.promptly.sync.passwords.ScopeConnect.State.Done }
        assertTrue(Pw.prefs.deviceId != before)
        assertFalse(client.unlocked)
        assertTrue("Turning it on was what was asked for", Pw.prefs.mailCodes)
        Harness.fill("master-password", Harness.MASTER)
        tap("unlock")
        // Back where it was, and it says what happened. The keyboard's closing, and a Back meant for it
        // would land on the screen instead.
        waitFor(By.res("autofill-enable"), 30_000)
        Thread.sleep(1_500)
        Harness.scrollToTag("mail-scope-done")
        waitFor(By.res("mail-scope-done"), 30_000)
        assertFalse(org.promptly.sync.passwords.ScopeConnect.active)
        assertEquals(listOf("mail_codes", "vault"), Harness.retrying429 { client.api.devices() }.single().scopes.sorted())
    }

    /** A browser signed in to someone else approves it: nothing swaps, and it says so. */
    @Test fun aBrowserSignedInAsSomeoneElseChangesNothing() {
        val bearer = args.getString("pwBearer10")
        val someoneElse = args.getString("pwBearer11")
        assumeTrue("No -e pwBearer10", !bearer.isNullOrEmpty() && !someoneElse.isNullOrEmpty())
        val client = oldPhone(bearer!!)
        val before = Pw.prefs.deviceId
        val token = Pw.prefs.deviceToken
        Store(ctx).account = null
        toggleInSettings()
        Harness.scrollTap("mail-scope-add")
        val code = waitFor(By.res("mail-scope-code"), 20_000).text
        val req = Request.Builder().url("$server/api/passwords/connect/code/$code/approve").header("Authorization", "Bearer $someoneElse").post(ByteArray(0).toRequestBody(null)).build()
        OkHttpClient().newCall(req).execute().use { assertEquals(204, it.code) }
        waitUntil("Refused by now") { org.promptly.sync.passwords.ScopeConnect.state.value == org.promptly.sync.passwords.ScopeConnect.State.Idle }
        // The panel has it by now (logged, on the runs this missed). What UiAutomator reads is a cache of
        // the tree that can miss this one change: refreshing the old code's node said it no longer exists.
        waitUntil("It should say so") {
            Harness.inst.uiAutomation.clearCache()
            Harness.device.hasObject(By.textContains("different Promptly account"))
        }
        assertFalse(Harness.device.hasObject(By.res("mail-scope-code")))
        assertEquals(before, Pw.prefs.deviceId)
        assertEquals(token, Pw.prefs.deviceToken)
        assertFalse(Pw.prefs.mailCodes)
        assertTrue("The vault's still open on the old token", client.unlocked)
        Harness.retrying429 { client.sync() }
    }

    /** With no app password: a code, a page opened in the browser and approved there, and the same result.
     *  The page itself isn't opened, since it would be Chrome. It's the browser's own API call. */
    @Test fun anOldPhoneWithNoAppPasswordAddsTheScopeThroughTheBrowser() {
        val bearer = args.getString("pwBearer8")
        assumeTrue("No -e pwBearer8", !bearer.isNullOrEmpty())
        val client = oldPhone(bearer!!)
        val before = Pw.prefs.deviceId
        Store(ctx).account = null
        toggleInSettings()
        Harness.scrollTap("mail-scope-add")
        val code = waitFor(By.res("mail-scope-code"), 20_000).text
        waitUntil("The browser would have been sent to approve it") { opened.isNotEmpty() }
        assertEquals("$server/passwords/connect?code=$code", opened.single())
        assertFalse("Nothing's changed until it's approved", Pw.prefs.mailCodes)

        val req = Request.Builder().url("$server/api/passwords/connect/code/$code/approve").header("Authorization", "Bearer $bearer").post(ByteArray(0).toRequestBody(null)).build()
        OkHttpClient().newCall(req).execute().use { assertEquals(204, it.code) }
        waitUntil("It's on once the phone has the scope") { Pw.prefs.mailCodes }
        assertTrue(client.unlocked)
        assertTrue(Pw.prefs.deviceId != before)
        assertEquals(listOf("mail_codes", "vault"), Harness.retrying429 { client.api.devices() }.single().scopes.sorted())
    }
}
