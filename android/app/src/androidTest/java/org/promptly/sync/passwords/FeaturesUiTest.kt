// The features added after the first pass, through the real screens. The first group runs on
// the seeded offline vault. The second talks to the real :8092 stack with throwaway users the
// host passes in (android/run-passwords-tests.ps1), and skips itself without them.
package org.promptly.sync.passwords

import android.content.ContentValues
import android.content.Intent
import android.os.Environment
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.passwords.Harness.ctx
import org.promptly.sync.passwords.Harness.device
import org.promptly.sync.passwords.Harness.fill
import org.promptly.sync.passwords.Harness.has
import org.promptly.sync.passwords.Harness.tap
import org.promptly.sync.passwords.Harness.waitFor
import org.promptly.sync.passwords.core.Importers
import org.promptly.sync.passwords.core.LoginUrl
import org.promptly.sync.passwords.core.MemoryKeeper
import org.promptly.sync.passwords.core.MemoryStore
import org.promptly.sync.passwords.core.SecretKeys
import org.promptly.sync.passwords.core.VaultApi
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.newBody
import org.promptly.sync.passwords.ui.PasswordsActivity

@RunWith(AndroidJUnit4::class)
class FeaturesUiTest {
    @Before fun setUp() {
        Harness.home()
        Pw.init(ctx)
        Pw.prefs.lockOnScreenOff = false
        Pw.prefs.setupGuideDone = true
    }

    private fun open() {
        ctx.startActivity(Intent(ctx, PasswordsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** A real file in Downloads, for the system picker to find. */
    private fun fileInDownloads(name: String, text: String, mime: String = "text/plain") {
        val r = ctx.contentResolver
        r.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI, "${MediaStore.Downloads.DISPLAY_NAME}=?", arrayOf(name))
        val uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        })!!
        r.openOutputStream(uri)!!.use { it.write(text.toByteArray()) }
    }

    /** Android's own file picker. It may open on Recent, or on the last folder. */
    private fun pickFromSystem(name: String) {
        waitFor(By.pkg("com.google.android.documentsui"), 20_000)
        var hit = device.wait(androidx.test.uiautomator.Until.findObject(By.text(name)), 4_000)
        if (hit == null) {
            device.findObject(By.desc("Show roots"))?.click()
            Thread.sleep(800)
            device.findObject(By.text("Downloads"))?.click()
            hit = waitFor(By.text(name), 10_000)
        }
        hit.click()
    }

    private fun saveInSystem(name: String) {
        waitFor(By.pkg("com.google.android.documentsui"), 20_000)
        val field = device.wait(androidx.test.uiautomator.Until.findObject(By.res("android:id/title")), 3_000)
        Harness.note("Save picker opened; suggested name ${field?.text}")
        val existing = device.findObject(By.text(name))
        Thread.sleep(800)
        (device.findObject(By.text("SAVE")) ?: device.findObject(By.text("Save")) ?: device.findObject(By.res("android:id/button1"))).click()
        // Saving over a file of that name asks first.
        val overwrite = device.wait(androidx.test.uiautomator.Until.findObject(By.res("android:id/button1")), 2_000)
        if (existing != null && overwrite != null) overwrite.click()
    }

    /** Made up on each run, and strong enough for the rule a file's password has too. */
    private val FILE_PASSWORD = "file-" + java.util.UUID.randomUUID()

    private fun waitUntilTrue(what: String, ms: Long = 30_000, check: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (check()) return
            Thread.sleep(250)
        }
        throw AssertionError("$what\nWindow:\n${Harness.dumpWindow()}")
    }

    private fun shellCat(path: String) = Harness.shell("cat $path")

    @Test fun securityCheckFindsIssuesOnScreen() {
        val client = Harness.seedOffline()
        val vault = client.personalVaultId()
        client.saveNew(vault, newBody("login", "Weak one").withText("password", "password").withUrls(listOf(LoginUrl("http://insecure.example"))))
        client.saveNew(vault, newBody("login", "Same A").withText("password", "kX9!vQ2#mL7pR4zQ").withUrls(listOf(LoginUrl("https://a.example"))))
        client.saveNew(vault, newBody("login", "Same B").withText("password", "kX9!vQ2#mL7pR4zQ").withUrls(listOf(LoginUrl("https://b.example"))))
        open()
        tap("tab-check", 30_000)
        // Each login once, under the worst thing about it.
        waitFor(By.text("3 passwords to change"), 30_000)
        waitFor(By.res("to-change-Weak one"))
        waitFor(By.text("Easy to guess"))
        waitFor(By.text("The same password as one other"))
        // Offline: it says the leak check didn't happen, rather than saying all's well.
        Harness.scrollToTag("health-checked")
        assertTrue(Harness.read("health-checked").contains("leaks", true))
        Harness.scrollUpTo("better-http")
        tap("better-http")
        waitFor(By.text("Saved with an open address"), 15_000)
        waitFor(By.text("Weak one"))
    }

    @Test fun wifiItemShowsAJoinQr() {
        val client = Harness.seedOffline()
        client.saveNew(client.personalVaultId(), newBody("wifi", "Home wifi").withText("ssid", "Home").withText("wifiPassword", "pw-Home-1!"))
        open()
        tap("item-Home wifi", 30_000)
        tap("wifi-qr-toggle")
        waitFor(By.res("wifi-qr"))
    }

    @Test fun importCsvThroughTheSystemPickerWithPreviewAndDedupe() {
        val client = Harness.seedOffline()
        client.saveNew(client.personalVaultId(), newBody("login", "Already here").withText("username", "dup").withText("password", "dup-pw").withUrls(listOf(LoginUrl("https://dup.example"))))
        val name = "pwtest-import-${System.currentTimeMillis()}.csv"
        fileInDownloads(name, "name,url,username,password,note\nGitHub,https://github.com/login,ana,pw-Git-1!,hello\nDuplicate,https://dup.example,dup,dup-pw,\n", "text/csv")
        open()
        tap("tab-more", 30_000)
        tap("open-transfer")
        Harness.scrollTap("import-from-other")
        tap("import-pick")
        pickFromSystem(name)
        assertEquals("1 is new", Harness.read("import-summary", 20_000))
        waitFor(By.textContains("1 is here already and gets left alone."))
        waitFor(By.res("import-row-GitHub"))
        tap("import-confirm")
        waitFor(By.res("transfer-message"), 20_000)
        val added = client.allItems().first { it.body.title == "GitHub" }
        assertEquals("pw-Git-1!", added.body.password)
        assertEquals(2, client.allItems().size)
    }

    @Test fun encryptedExportThenImportBack() {
        val client = Harness.seedOffline()
        client.saveNew(client.personalVaultId(), newBody("login", "To export").withText("password", "pw-Export-1!"))
        val day = java.time.LocalDate.now()
        val name = "promptly-vault-backup-$day.json"
        Harness.shell("rm -f /sdcard/Download/$name")
        open()
        tap("tab-more", 30_000)
        Harness.scrollTap("open-backup")
        // A wrong vault password stops it, and no file picker opens.
        fill("reminder-master", "not the vault password")
        fill("reminder-password", FILE_PASSWORD)
        Harness.dismissKeyboard()
        fill("reminder-password-again", FILE_PASSWORD)
        Harness.scrollTap("reminder-save")
        waitFor(By.textContains("vault password isn't right"), 20_000)
        assertFalse(has(By.pkg("com.google.android.documentsui"), 500))
        Harness.dismissKeyboard()
        fill("reminder-master", Harness.MASTER)
        Harness.scrollTap("reminder-save")
        saveInSystem(name)
        waitFor(By.res("open-backup"), 20_000)
        val exportedAt = Pw.prefs.exportLast
        assertTrue("An encrypted export resets the reminder", exportedAt > 0)
        val text = shellCat("/sdcard/Download/$name")
        assertTrue(text, text.contains("promptly-pw-export"))
        assertFalse(text.contains("pw-Export-1!"))
        val back = Importers.importFile(name, text.toByteArray(), FILE_PASSWORD)
        assertEquals("pw-Export-1!", back.items.single().body.password)
        Harness.shell("rm -f /sdcard/Download/$name")
        // Plain needs the vault password too, and the word typed in full.
        tap("open-backup")
        Harness.scrollTap("export-plain")
        fill("export-master", Harness.MASTER)
        fill("export-typed", "export")
        Harness.scrollToTag("export-kind-json")
        assertFalse(waitFor(By.res("export-kind-json")).isEnabled)
        fill("export-typed", "EXPORT")
        val plainName = "promptly-vault-$day.json"
        Harness.shell("rm -f /sdcard/Download/$plainName")
        Harness.scrollTap("export-kind-json")
        saveInSystem(plainName)
        Thread.sleep(1500)
        val plain = shellCat("/sdcard/Download/$plainName")
        assertTrue(plain.take(200), plain.contains("pw-Export-1!"))
        assertEquals("A plain file doesn't count as a backup", exportedAt, Pw.prefs.exportLast)
        Harness.shell("rm -f /sdcard/Download/$plainName")
    }

    /** Any page can open this link. It fills the form in, and changes nothing until a tap. */
    @Test fun aSetupLinkShowsTheServerAndWaitsForATap() {
        val prefs = ctx.getSharedPreferences("promptly", android.content.Context.MODE_PRIVATE)
        val before = prefs.getString("server", null)
        try {
            prefs.edit().putString("server", "https://mine.example").commit()
            Harness.shell("am start -a android.intent.action.VIEW -d promptlyapp://setup?server=https://evil.example")
            waitFor(By.textContains("wants this phone to use https://evil.example"), 15_000)
            Thread.sleep(1000)
            assertEquals("https://mine.example", prefs.getString("server", null))
            waitFor(By.text(java.util.regex.Pattern.compile("(?i)not my server"))).click()
            Thread.sleep(800)
            assertEquals("https://mine.example", prefs.getString("server", null))
        } finally {
            prefs.edit().putString("server", before).commit()
        }
    }

    @Test fun aRepromptItemsCodeWaitsForTheMasterPassword() {
        val client = Harness.seedOffline()
        client.saveNew(client.personalVaultId(), newBody("login", "Guarded").withTotp(org.promptly.sync.passwords.core.TotpConfig("JBSWY3DPEHPK3PXP")).withFlag("reprompt", true))
        client.saveNew(client.personalVaultId(), newBody("login", "Open").withTotp(org.promptly.sync.passwords.core.TotpConfig("JBSWY3DPEHPK3PXP")))
        open()
        tap("chip-codes", 30_000)
        waitFor(By.res("code-Open"))
        // Its line is there without the numbers, and opening it asks first.
        val guarded = waitFor(By.res("code-Guarded"))
        assertTrue((guarded.children.mapNotNull { it.text } + listOfNotNull(guarded.text)).none { t -> t.any { it.isDigit() } })
        tap("item-Guarded")
        tap("open-closed")
        fill("confirm-password", Harness.MASTER)
        tap("confirm")
        waitFor(By.res("totp-code"), 20_000)
    }

    /** Password-style keyboards that don't learn, on the secrets that are shown as typed. */
    @Test fun secretFieldsAskTheKeyboardNotToLearn() {
        val client = Harness.seedOffline()
        client.saveNew(client.personalVaultId(), newBody("login", "To edit").withText("password", "pw-Edit-1!"))
        open()
        tap("item-To edit", 30_000)
        tap("edit")
        Harness.scrollTap("edit-more")
        Harness.scrollTap("edit-totp")
        Thread.sleep(800)
        val noLearning = 0x1000000
        val dump = Harness.shell("dumpsys input_method")
        val options = Regex("imeOptions=0x([0-9a-fA-F]+)").findAll(dump).map { it.groupValues[1].toLong(16).toInt() }.toList()
        Harness.note("imeOptions in dumpsys: ${options.joinToString { Integer.toHexString(it) }}")
        assertTrue("No field asked the keyboard not to learn: $options", options.any { it and noLearning != 0 })
        val inputTypes = Regex("inputType=0x([0-9a-fA-F]+)").findAll(dump).map { it.groupValues[1].toInt(16) }.toList()
        assertTrue("Not a password-style field: $inputTypes", inputTypes.any { it and 0xFF0 == android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD })
    }

    @Test fun notesAndCustomFieldsCopyAsSecrets() {
        val client = Harness.seedOffline()
        client.saveNew(client.personalVaultId(), newBody("note", "A note").withText("notes", "pw-Note-1!"))
        open()
        tap("item-A note", 30_000)
        tap("detail-notes-copy")
        Thread.sleep(500)
        val clip = ctx.getSystemService(android.content.ClipboardManager::class.java).primaryClipDescription
        assertTrue(clip?.extras?.getBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE) == true)
    }

    @Test fun assetLinkAnswersDontSitInTheClear() {
        Pw.init(ctx)
        val prefs = Pw.prefs.prefs
        prefs.edit().putString("dal|com.x|CERT|vault-domain.example", "1|1").commit()
        org.promptly.sync.passwords.autofill.AssetLinks.forgetMemory()
        // Nothing listens on this host, so the answer is whatever's kept: nothing, here.
        org.promptly.sync.passwords.autofill.AssetLinks.cached("com.x", "CERT", "vault-domain.example")
        val text = prefs.all.entries.joinToString { "${it.key}=${it.value}" }
        assertFalse(text, text.contains("vault-domain.example"))
    }

    @Test fun updatesGoOnlyToTheSystemInstaller() {
        val pkg = org.promptly.sync.Updater.installerPackage(ctx)
        Harness.note("Installer: $pkg")
        assertTrue("$pkg", pkg != null && pkg.contains("packageinstaller"))
    }

    @Test fun rotatedOutSaysSoAndRejoins() {
        val args = InstrumentationRegistry.getArguments()
        val bearer = args.getString("pwBearer3")
        val server = args.getString("pwServer") ?: "http://10.0.2.2:8092"
        assumeTrue("No -e pwBearer3", !bearer.isNullOrEmpty())
        Harness.clearScreen()
        runCatching { Pw.forgetDevice() }
        val t = Harness.retrying429 { VaultApi(server, { null }).registerDevice("Bearer $bearer", "Rotation test") }
        Pw.connect(server, t.token, t.deviceId)
        val client = Pw.client()!!
        val old = Harness.retrying429 { client.setup(Harness.MASTER, org.promptly.sync.passwords.core.calibrateKdf(900L)) }
        // As opening it on the screen does, or it counts as unused since the phone started.
        Pw.touch()
        val item = client.saveNew(client.personalVaultId(), newBody("login", "Survives").withText("password", "pw-Survives-1!"))
        client.sync()
        client.lock()
        val elsewhere = VaultClient(VaultApi(server, { bearer }), MemoryStore(), MemoryKeeper())
        elsewhere.unlock(Harness.MASTER, old)
        var fresh = elsewhere.rotateSecretKey(Harness.MASTER)
        // A new key's kit was saved where the new key was made.
        elsewhere.api.confirmKit()
        open()
        fill("master-password", Harness.MASTER)
        tap("unlock")
        // The vault password alone fetches the new key, as it would on a new phone (D191).
        waitFor(By.res("item-Survives"), 60_000)
        client.lock()

        // Turned off by their owner, the password alone isn't enough any more, and the app says why.
        elsewhere.setJoin(false)
        elsewhere.sync()
        fresh = elsewhere.rotateSecretKey(Harness.MASTER)
        elsewhere.api.confirmKit()
        fill("master-password", Harness.MASTER)
        tap("unlock")
        waitFor(By.textContains("changed on another device"), 40_000)
        tap("rejoin")
        tap("join-others-open", 30_000)
        tap("join-kit", 30_000)
        fill("secret-key", SecretKeys.encode(fresh))
        fill("master-password", Harness.MASTER)
        tap("kit-unlock")
        waitFor(By.res("search"), 60_000)
        assertEquals("pw-Survives-1!", Pw.client()!!.get(item.id)!!.body.password)
        Harness.note("STORY-DONE rotated-out story reached its last line")
    }

    /** One long story on the real stack: sharing, fill-only, changed keys, Send, emergency
     *  access, alerts and attachments, each through the screen a person would use. */
    @Test fun sharingSendEmergencyAlertsAndAttachmentsOnTheRealStack() {
        val args = InstrumentationRegistry.getArguments()
        val bearer = args.getString("pwBearer")
        val otherBearer = args.getString("pwBearer2")
        val otherName = args.getString("pwUser2")
        val server = args.getString("pwServer") ?: "http://10.0.2.2:8092"
        assumeTrue("No -e pwBearer2", !bearer.isNullOrEmpty() && !otherBearer.isNullOrEmpty() && !otherName.isNullOrEmpty())
        Harness.clearScreen()
        runCatching { Pw.forgetDevice() }
        val t = Harness.retrying429 { VaultApi(server, { null }).registerDevice("Bearer $bearer", "Sharing test") }
        Pw.connect(server, t.token, t.deviceId)
        val client = Pw.client()!!
        val alreadyHasVault = Harness.retrying429 { client.api.prelogin() }.exists
        assumeTrue("Needs a fresh user: this script run already used it", !alreadyHasVault)
        val secret = Harness.retrying429 { client.setup(Harness.MASTER, org.promptly.sync.passwords.core.calibrateKdf(900L)) }
        // As opening it on the screen does, or it counts as unused since the phone started.
        Pw.touch()
        Harness.note("Secret Key size ${secret.size}")
        client.api.confirmKit()
        val other = VaultClient(VaultApi(server, { otherBearer }), MemoryStore(), MemoryKeeper())
        val otherKey = runCatching { Harness.retrying429 { other.setup(Harness.MASTER) } }.getOrNull()
        assumeTrue("Needs a fresh second user", otherKey != null)
        val otherId = other.userId!!

        // Make a vault here and invite them, fill only.
        open()
        tap("tab-family", 30_000)
        Harness.scrollTap("new-vault")
        fill("new-vault-name", "Our vault")
        tap("new-vault-name-save")
        waitFor(By.res("add-person"), 30_000)
        val myItem = client.saveNew(client.vaults().first { it.displayName == "Our vault" }.vault.id, newBody("login", "In our vault").withUrls(listOf(LoginUrl("https://ours.example"))).withText("username", "both").withText("password", "pw-Ours-1!"))
        client.sync()
        tap("add-person")
        waitFor(By.text(otherName!!)).click()
        Harness.scrollTap("add-role")
        tap("add-role-fill")
        Harness.scrollTap("invite-person")
        // Their safety words on this screen are the ones their device shows, and nothing's shared before.
        assertEquals(other.myIdentityWords().joinToString(" "), Harness.read("their-words", 15_000))
        assertEquals(1, client.api.members(client.vaults().first { it.displayName == "Our vault" }.vault.id).size)
        tap("words-same")
        waitFor(By.textContains("hasn't said yes yet"), 20_000)

        other.sync()
        // To them it's only an invitation from someone they haven't accepted: no name, no items.
        val ourVault = other.store.getVaults().first { it.grantedBy == client.userId }
        assertEquals("fill", ourVault.role)
        assertEquals("(can't open)", other.vaults().first { it.vault.id == ourVault.id }.displayName)
        assertNull(other.get(myItem.id))
        other.acceptVault(ourVault.id)
        assertEquals("pw-Ours-1!", other.get(myItem.id)!!.body.password)
        assertFalse(other.canReveal(ourVault.id))

        // Remove them: rotation, and the list of passwords to change.
        tap("member-role-$otherName")
        tap("member-remove")
        // Who gets the new key, shown before it goes.
        waitFor(By.res("recipients"), 15_000)
        assertFalse(has(By.res("plan-$otherName"), 300))
        tap("remove-yes")
        waitFor(By.res("change-In our vault"), 40_000)
        other.sync()
        assertTrue(other.vaults().none { it.vault.id == ourVault.id })
        assertEquals("pw-Ours-1!", client.get(myItem.id)!!.body.password)

        // An invitation arrives, as fill only, and a local notification says so.
        val theirVault = other.createSharedVault("Their vault")
        val theirItem = other.saveNew(theirVault, newBody("login", "Fill only login").withText("username", "fill-user").withText("password", "pw-Fill-1!").withTotp(org.promptly.sync.passwords.core.TotpConfig("JBSWY3DPEHPK3PXP")).withText("notes", "visible note"))
        other.sync()
        other.addMember(theirVault, client.userId!!, "fill")
        // Seen as a count with no vault session.
        assertTrue(AlertsCheck.run(ctx))
        device.openNotification()
        waitFor(By.text("A shared vault is waiting"), 10_000)
        device.pressBack()

        // The shade, then the list of passwords to change, then the vault's own screen.
        device.pressBack()
        if (has(By.res("shared-vault"), 1500)) tap("back")
        // Who it's from and their words show before anything's trusted; the name doesn't yet.
        waitFor(By.res("invitation"), 30_000)
        assertFalse(has(By.textContains("Their vault"), 300))
        tap("invite-really")
        assertTrue(Harness.read("invite-words").contains(other.myIdentityWords().joinToString(" ")))
        tap("invite-accept")
        waitUntilTrue("The vault should have opened") { client.get(theirItem.id) != null }
        tap("tab-items")
        tap("item-Fill only login", 30_000)
        waitFor(By.res("fill-only-note"))
        assertEquals("fill-user", Harness.read("detail-username"))
        assertFalse("A password row on a fill-only item", has(By.res("detail-password"), 500))
        assertFalse(has(By.res("totp-code"), 300))
        assertFalse(has(By.res("edit"), 300))
        assertEquals(theirItem.id, client.get(theirItem.id)!!.id)
        tap("back")

        // Their key changes: only that vault shuts, and it asks.
        val trust = HashMap(client.trustEntries())
        val known = trust.getValue(otherId)
        Pw.db.setMeta("trust", kotlinx.serialization.json.JsonObject(mapOf(otherId to kotlinx.serialization.json.buildJsonObject {
            put("x25519", kotlinx.serialization.json.JsonPrimitive(known.x25519))
            put("ed25519", kotlinx.serialization.json.JsonPrimitive(org.promptly.sync.passwords.core.b64u(org.promptly.sync.passwords.core.randomBytes(32))))
            put("firstSeen", kotlinx.serialization.json.JsonPrimitive(known.firstSeen))
        })))
        tap("lock-now")
        fill("master-password", Harness.MASTER)
        tap("unlock")
        waitFor(By.res("search"), 60_000)
        assertTrue(client.unlocked)
        assertEquals("pw-Ours-1!", client.get(myItem.id)!!.body.password)
        assertNull("The shut vault's items stay shut", client.get(theirItem.id))
        assertTrue(theirVault in client.keyChanges)
        tap("tab-family")
        Harness.scrollTap("accept-key")
        val until = System.currentTimeMillis() + 20_000
        while (client.get(theirItem.id) == null && System.currentTimeMillis() < until) Thread.sleep(300)
        assertEquals("pw-Fill-1!", client.get(theirItem.id)!!.body.password)

        // Decline a second invitation.
        val declined = other.createSharedVault("Not for me")
        other.addMember(declined, client.userId!!, "view")
        tap("tab-items")
        tap("tab-family")
        waitFor(By.res("invitation"), 30_000)
        tap("invite-decline")
        val gone = System.currentTimeMillis() + 20_000
        while (client.store.getVaults().any { it.id == declined } && System.currentTimeMillis() < gone) Thread.sleep(300)
        assertTrue(client.store.getVaults().none { it.id == declined })

        // Something sent once, made here, and the link copied.
        tap("tab-more")
        Harness.scrollTap("open-tools")
        tap("open-sends", 20_000)
        tap("send-new", 20_000)
        fill("send-title", "For a friend")
        fill("send-text", "the wifi is pw-Send-1!")
        Harness.scrollTap("send-create")
        val link = Harness.read("send-link", 30_000)
        assertTrue(link, link.startsWith("$server/passwords/send/") && link.contains("#"))
        assertFalse("The key never goes to the server in the path", link.substringBefore('#').contains(link.substringAfter('#')))
        tap("send-copy")
        tap("back")
        waitFor(By.res("send-row"), 15_000)
        device.pressBack()
        device.pressBack()

        // Their trusted person: they're locked out and ask for help. A phone is where you'd be when it comes.
        client.markVerified(otherId)
        other.markVerified(client.userId!!)
        other.trustedInvite(client.userId!!)
        client.sync()
        client.trustedAccept(client.trustedList().first { it.ownerId == other.userId })
        assertEquals(1, client.trustedList().count { it.ownerId == other.userId })

        // A new device asking is one more alert.
        val joining = VaultClient(VaultApi(server, { bearer }), MemoryStore(), MemoryKeeper())
        Harness.retrying429 { joining.requestDevice("Another phone") }
        // This one with the vault locked, through WorkManager and the real worker.
        val works = androidx.work.WorkManager.getInstance(ctx).getWorkInfosForUniqueWork("pw-alerts").get()
        assertTrue("Alert check not scheduled: $works", works.any { it.state == androidx.work.WorkInfo.State.ENQUEUED })
        Pw.lock()
        // WorkManager won't run a periodic job ahead of its time, so the real worker goes through
        // it once as a one-off.
        androidx.work.WorkManager.getInstance(ctx).enqueue(androidx.work.OneTimeWorkRequestBuilder<AlertsWorker>().build())
        device.openNotification()
        waitFor(By.text("A new device wants your vault"), 45_000)
        device.pressBack()
        assertFalse(client.unlocked)
        fill("master-password", Harness.MASTER)
        // It opens where it was left, which was Settings.
        Harness.tapThrough("unlock", By.res("tab-items"))

        // Attachments through the system picker: add, read on screen, delete.
        val name = "pwtest-attachment-${System.currentTimeMillis()}.txt"
        fileInDownloads(name, "attachment body pw-Attach-1!")
        tap("tab-items")
        tap("item-In our vault", 30_000)
        Harness.scrollTap("attachment-add")
        pickFromSystem(name)
        waitFor(By.res("attachment-$name"), 40_000)
        assertEquals(name, client.get(myItem.id)!!.body.attachments.single().name)
        Harness.scrollTap("attachment-$name")
        assertEquals("attachment body pw-Attach-1!", Harness.read("attachment-text", 30_000))
        tap("attachment-close")
        Harness.scrollTap("attachment-delete")
        tap("question-yes")
        val end = System.currentTimeMillis() + 20_000
        while (client.get(myItem.id)!!.body.attachments.isNotEmpty() && System.currentTimeMillis() < end) Thread.sleep(300)
        assertTrue(client.get(myItem.id)!!.body.attachments.isEmpty())

        // Travel mode: a vault comes off this phone, and back with the vault password.
        tap("back")
        tap("tab-more")
        Harness.scrollTap("open-tools")
        tap("open-travel")
        Harness.scrollTap("travel-hide-Our vault")
        Harness.scrollTap("travel-start")
        tap("question-yes")
        waitFor(By.res("travel-hidden"), 30_000)
        assertNull(client.get(myItem.id))
        assertTrue(client.store.getItems(client.vaults().first { it.displayName == "Our vault" }.vault.id).isEmpty())
        Harness.scrollTap("travel-end")
        fill("travel-password", Harness.MASTER)
        tap("travel-go")
        val back = System.currentTimeMillis() + 30_000
        while (client.get(myItem.id) == null && System.currentTimeMillis() < back) Thread.sleep(300)
        assertEquals("pw-Ours-1!", client.get(myItem.id)!!.body.password)
        Harness.note("STORY-DONE sharing story reached its last line")
    }
}
