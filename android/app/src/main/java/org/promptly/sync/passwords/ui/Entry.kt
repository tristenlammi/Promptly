// One entry opened: what it is, its lines, who can use it, and everything that goes with it.
package org.promptly.sync.passwords.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.promptly.sync.passwords.Links
import org.promptly.sync.passwords.core.AttachmentRef
import org.promptly.sync.passwords.core.Attachments
import org.promptly.sync.passwords.core.CheckUp
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.Match
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Totp
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.fromUtf8
import org.promptly.sync.passwords.core.parseInstant
import org.promptly.sync.passwords.core.wifiQrText

private enum class Over { Share, Once, History, Files }

internal fun dayText(iso: String?): String {
    val d = iso?.let { parseInstant(it) }?.atZone(ZoneId.systemDefault())?.toLocalDate() ?: return "a while ago"
    return when (ChronoUnit.DAYS.between(d, LocalDate.now())) {
        0L -> "today"
        1L -> "yesterday"
        else -> d.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    }
}

/** Only an address a browser can open. */
internal fun webUrl(url: String?): String? {
    val u = url?.trim().orEmpty()
    return when {
        u.startsWith("https://", true) || u.startsWith("http://", true) -> u
        u.isEmpty() || ':' in u || Match.parseAppUrl(u) != null || Match.hostOf("https://$u") == null -> null
        else -> "https://$u"
    }
}

@Composable
internal fun EntryScreen(id: String) {
    val desk = desk
    val client = desk.client
    val item = remember(desk.everything, id) { client.get(id) }
    if (item == null || item.deleted) {
        if (desk.read) LaunchedEffect(id) { desk.back() }
        return
    }
    var over by remember { mutableStateOf<Over?>(null) }
    var passed by remember { mutableStateOf(desk.mayShow(item)) }
    val b = item.body
    val fillOnly = desk.fillOnly(item.vaultId)
    val canEdit = client.canEdit(item.vaultId)
    val role = desk.vaults.firstOrNull { it.vault.id == item.vaultId }?.vault?.role ?: "manage"
    // What somebody else shared is theirs to pass on. What's in a shared vault goes by that vault.
    val direct = client.isDirect(item.vaultId)
    val canShare = client.isOwn(item.vaultId) || (direct && role == "manage")
    val closed = b.reprompt && !passed
    val close = { over = null }

    when (over) {
        Over.Share -> return ShareScreen(item, close) { over = Over.Once }
        Over.Once -> return OnceScreen(item, close)
        Over.History -> return HistoryScreen(item, close)
        Over.Files -> return FromFilesPane(client, item, close)
        null -> Unit
    }

    fun save(next: ItemBody, done: () -> Unit = {}) = desk.act({ client.update(id, next) }) { done(); desk.sync() }
    fun remove() = desk.act({ client.trashItem(id) }) {
        desk.back()
        desk.sync()
        desk.say("${b.title} deleted", Offer("Undo") { desk.act({ client.restoreItem(id) }) { desk.said = null; desk.sync() } })
    }

    fun putAway() = save(b.withFlag("archived", !b.archived)) {
        desk.say(if (b.archived) "${b.title} is back in the list" else "${b.title} put away", Offer("Undo") {
            client.get(id)?.let { now -> save(now.body.withFlag("archived", b.archived)) { desk.said = null } }
        })
    }
    val change = { desk.change(listOf(id)) }

    Column(Modifier.fillMaxSize().testTag("item-detail")) {
        Header("", { desk.back() }) {
            if (closed) return@Header
            if (canEdit) IconPress(if (b.favorite) Marks.StarOn else Marks.Star, if (b.favorite) "Don't keep at the top" else if (desk.wallet) "Keep it in Every day" else "Keep at the top", Modifier.testTag("favorite"), if (b.favorite) ink.text else ink.textMuted) { save(b.withFlag("favorite", !b.favorite)) }
            MoreMenu("More for ${b.title}", listOfNotNull(
                if (canEdit && !fillOnly && b.kind == "login" && !b.password.isNullOrEmpty()) Choice(if (b.str("pendingPassword") != null) "Finish changing the password" else "Change the password", "detail-change", Marks.Refresh, run = change) else null,
                if (!fillOnly) Choice("Send it once", "detail-once", Marks.Send) { over = Over.Once } else null,
                if (!fillOnly) Choice("Earlier versions", "history", Marks.History) { over = Over.History } else null,
                if (canEdit) Choice(if (b.archived) "Put back in the list" else "Put away", "archive", if (b.archived) Marks.Unarchive else Marks.Archive) { putAway() } else null,
                if (canEdit) Choice("Delete", "trash", Marks.Trash, danger = true) { remove() } else null,
            ), "detail-more")
            if (canEdit) TextButton({ desk.go(Go.Edit(id)) }, Modifier.testTag("edit")) {
                Icon(Marks.Edit, null, Modifier.size(18.dp))
                Text("Edit")
            }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 90.dp), Arrangement.spacedBy(14.dp)) {
            if (closed) {
                Column(Modifier.fillMaxWidth().padding(top = 40.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
                    EntryTile(item, 56.dp)
                    Text(b.title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.testTag("detail-title"))
                    Small("This one asks for your vault password first.")
                    OutlinedButton({ desk.guard(item) { passed = true } }, Modifier.testTag("open-closed")) {
                        Icon(Marks.Key, null, Modifier.size(18.dp))
                        Text("Open it")
                    }
                }
                return@Column
            }
            val site = Show.siteOf(item)
            val href = b.urls.firstNotNullOfOrNull { webUrl(it.url) }
            val lines = Show.linesOf(item, fillOnly)
            val plastic = desk.wallet && isPlastic(item) && !fillOnly
            EntryHead(item, listOf(site ?: kindLabel(b.kind)).plus(b.tags).joinToString(", "), href, plastic)
            if (desk.wallet && canShare && !plastic) WhoFaces(item, { over = Over.Share }, { over = Over.Once })

            val found = desk.toChange()?.firstOrNull { it.item.id == id }
            if (b.str("pendingPassword") != null && canEdit) Notice("A new password is waiting for ${b.title} to take it.", Modifier.testTag("detail-pending"), Tone.Warn, "Finish" to change)
            else if (found != null && canEdit) Notice("${CheckUp.reasonText(found)}.", Modifier.testTag("found"), Tone.Warn, "Change it" to change)
            Show.runsOut(b)?.let { Notice("$it.", tone = Tone.Warn) }
            Conflicts(item) { next -> save(next) { desk.say("Saved") } }
            if (fillOnly) Notice("This was shared so you can fill it, not see it. That isn't a lock: this device holds the key, so someone determined could still get at it.", Modifier.testTag("fill-only-note"))
            if (b.totp != null && !fillOnly) ClockNote(client)

            if (plastic) CardFace(item, lines)
            val shown = if (plastic) lines.filter { it.id !in ON_CARD } else lines
            if (shown.isNotEmpty()) Lines { shown.forEachIndexed { n, l -> CopyLine(item, l, n == 0) } }
            ExpiryReminderRow(client, item, canEdit)
            if (!desk.wallet || !canShare || plastic) WhoLine(item, canShare, direct) { if (canShare) over = Over.Share else desk.go(Go.SharedVault(item.vaultId)) }
            Extras(item, canEdit, fillOnly) { over = Over.Files }
            Small(if (b.kind == "login" && b.str("passwordChangedAt") != null) "Password changed ${dayText(b.str("passwordChangedAt"))}" else "Changed ${dayText(b.updatedAt)}", Modifier.padding(horizontal = 4.dp))
        }
    }
}

@Composable
private fun EntryHead(item: Item, under: String, href: String?, plastic: Boolean) {
    val ctx = LocalContext.current
    val open: @Composable () -> Unit = { if (href != null) OutlinedButton({ Links.open(ctx, href) }, Modifier.testTag("detail-open")) { Text("Open") } }
    if (desk.wallet) Column(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        if (!plastic) EntryTile(item, 76.dp)
        Text(item.body.title, Modifier.testTag("detail-title").semantics { heading() }, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Small(under, Modifier.testTag("detail-tags"))
        open()
    }
    else Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        EntryTile(item, 56.dp)
        Column(Modifier.weight(1f)) {
            Text(item.body.title, Modifier.testTag("detail-title").semantics { heading() }, style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Small(under, Modifier.testTag("detail-tags"))
        }
        open()
    }
}

/** Codes come from the clock, so a wrong one is the likeliest reason they don't work. */
@Composable
private fun ClockNote(client: VaultClient) {
    val off = abs(client.serverTimeOffsetMs) / 1000
    if (off > 30) Notice("This phone's clock is $off seconds off the server's, so codes may not work. Set it to change by itself in the phone's settings.", Modifier.testTag("clock-off"), Tone.Warn)
}

@Composable
private fun WhoLine(item: Item, canShare: Boolean, direct: Boolean, onClick: () -> Unit) {
    val desk = desk
    val named = !desk.client.isOwn(item.vaultId) && !direct
    val who = desk.inVault(item.vaultId)
    val name = desk.nameOf(item.vaultId)
    val text = when {
        named -> "Everyone in $name can use this"
        who.isEmpty() -> "Only you"
        name == "Everyone at home" -> "Everyone at home can use this"
        else -> "${Show.andList(who.map { it.name })} can use this"
    }
    Lines {
        LineRow(
            text, Modifier.testTag("who"), first = true, lead = { if (who.isEmpty()) Icon(Marks.People, null, Modifier.size(20.dp), tint = ink.textMuted) else FacesOf(who.map { it.name }) },
            value = if (canShare) (if (who.isEmpty()) "Share" else "Change") else null, onClick = if (canShare || named) onClick else null,
        )
    }
}

/** The vault kept both sides of a change it couldn't join up by itself. */
@Composable
private fun Conflicts(item: Item, save: (ItemBody) -> Unit) {
    val list = item.body.conflicts
    if (list.isEmpty()) return
    Card(Modifier.fillMaxWidth().testTag("conflict"), Tone.Warn) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(10.dp)) {
            Text("Changed in two places at once", fontWeight = FontWeight.SemiBold)
            Text("What's shown is one of the two. Pick which to keep; nothing was lost.")
            list.forEachIndexed { n, c ->
                val other = (c["body"] as? JsonObject)?.let { ItemBody(LinkedHashMap(it)) } ?: return@forEachIndexed
                val rest = list.filterIndexed { i, _ -> i != n }.let { if (it.isEmpty()) null else JsonArray(it) }
                HorizontalDivider()
                Small("The other one, ${(c["at"] as? JsonPrimitive)?.contentOrNull?.let { localTime(it) } ?: "from another device"}")
                other.username?.let { Text("Username: $it") }
                other.password?.let { HiddenRow("Password", it, "conflict-password") }
                other.notes?.let { Text("Note: $it") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({ save(other.with("conflicts" to rest, "createdAt" to item.body["createdAt"], "updatedAt" to item.body["updatedAt"])) }, Modifier.testTag("conflict-use-other")) { Text("Use this one") }
                    OutlinedButton({ save(item.body.with("conflicts" to rest)) }, Modifier.testTag("conflict-keep")) { Text("Keep what's shown") }
                }
            }
        }
    }
}

/** A secret that isn't one of an entry's own lines: an old password, a setup key. */
@Composable
internal fun HiddenRow(label: String, value: String, tag: String, what: String = label, first: Boolean = true) {
    val desk = desk
    var shown by remember(value) { mutableStateOf(false) }
    SensitiveWhile(shown)
    if (!first) HorizontalDivider()
    Row(Modifier.fillMaxWidth().clickable(onClickLabel = "Copy") { desk.copyText(what, value) }.testTag("$tag-copy").heightIn(min = 60.dp).padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Small(label)
            if (shown) Text(coloured(value), Modifier.testTag(tag), fontSize = 16.sp) else Text(DOTS, Modifier.testTag(tag), letterSpacing = 1.5.sp)
        }
        Eyelet(shown, what.lowercase(), "$tag-show") { shown = it }
        Box(Modifier.size(width = 40.dp, height = 48.dp), contentAlignment = Alignment.Center) { Icon(Marks.Copy, null, Modifier.size(18.dp), tint = ink.textMuted) }
    }
}

/** Everything that goes with it besides its lines: passkeys, its note, places, files, its setup key. */
@Composable
private fun Extras(item: Item, canEdit: Boolean, fillOnly: Boolean, onFiles: () -> Unit) {
    val ctx = LocalContext.current
    val b = item.body
    val note = b.notes?.takeIf { it.isNotEmpty() && b.kind != "note" }
    val places = b.urls.filter { it.url.isNotEmpty() }.let { l -> if (l.size > 1 || l.any { Match.parseAppUrl(it.url) != null }) l else emptyList() }
    if (b.passkeys.isNotEmpty() || note != null || places.isNotEmpty()) Lines {
        var first = true
        b.passkeys.forEach { p ->
            LineRow("Passkey saved", Modifier.testTag("detail-passkey"), Marks.Finger, "${p.userName.ifEmpty { p.rpName ?: p.rpId }}, made ${dayText(p.createdAt)}. Signs you in on your phone and in Promptly's browser.", first = first)
            first = false
        }
        if (note != null) {
            if (!first) HorizontalDivider()
            first = false
            SelectionContainer { Text(note, Modifier.testTag("detail-notes").padding(16.dp)) }
        }
        places.forEach { u ->
            val app = Match.parseAppUrl(u.url)
            val href = webUrl(u.url)
            LineRow(app?.pkg ?: u.url, Modifier.testTag("detail-url"), if (app != null) Marks.Phone else Marks.Globe, if (app != null) "App on a phone" else null, first = first, onClick = href?.let { { Links.open(ctx, it) } })
            first = false
        }
    }
    if (b.kind == "wifi" && !b.str("ssid").isNullOrEmpty() && !fillOnly) {
        var on by remember { mutableStateOf(false) }
        SensitiveWhile(on)
        Lines {
            if (on) Column(Modifier.fillMaxWidth().padding(20.dp), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
                QrImage(wifiQrText(b), Modifier.testTag("wifi-qr"))
                Small("Point a phone's camera at it to join.")
            } else LineRow("Show a square to scan, so a guest can join", Modifier.testTag("wifi-qr-toggle"), Marks.Wifi, first = true) { on = true }
        }
    }
    AttachmentsPanel(item, canEdit, onFiles)
    if (b.totp != null && !fillOnly) Lines(Modifier.testTag("setup-key")) { HiddenRow("Setup key for the one-time code", Totp.toOtpauth(b.totp!!), "detail-setup", "Setup key") }
}

// ---- What it was before ---------------------------------------------------------------------------

@Composable
private fun HistoryScreen(item: Item, onBack: () -> Unit) {
    val desk = desk
    val client = desk.client
    var versions by remember { mutableStateOf<List<VaultClient.Version>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { withContext(Dispatchers.IO) { runCatching { withSession(client) { client.versions(item.id) } } }.onSuccess { versions = it }.onFailure { error = errorText(it) } }
    fun restore(old: ItemBody) {
        val was = item.body
        // As it was then, with the passwords since kept in its history.
        val next = old.with("conflicts" to null, "seq" to null, "createdAt" to was["createdAt"], "updatedAt" to was["updatedAt"], "passwordHistory" to was["passwordHistory"])
        desk.act({ client.update(item.id, next) }) {
            onBack()
            desk.sync()
            desk.say("Put back as it was", Offer("Undo") { desk.act({ client.update(item.id, was.with("passwordHistory" to client.get(item.id)?.body?.get("passwordHistory"))) }) { desk.said = null; desk.sync() } })
        }
    }
    Page("Earlier versions", onBack, "history-page", sub = item.body.title) {
        if (item.body.passwordHistory.isNotEmpty()) {
            Section("Earlier passwords")
            Lines { item.body.passwordHistory.forEachIndexed { n, (pw, at) -> HiddenRow("Until ${localTime(at)}", pw, "history-password", "Old password", n == 0) } }
            Section("Earlier versions")
        }
        error?.let { ErrorCard(it) }
        val list = versions
        if (list == null && error == null) Working("Looking…")
        if (list != null && list.isEmpty()) Small("No earlier versions.", Modifier.padding(horizontal = 4.dp))
        if (!list.isNullOrEmpty()) Lines {
            list.forEachIndexed { n, v -> LineRow(v.body.title, detail = localTime(v.createdAt), first = n == 0, end = { if (desk.client.canEdit(item.vaultId)) OutlinedButton({ restore(v.body) }, Modifier.padding(end = 6.dp).testTag("version-restore")) { Text("Restore") } }) }
        }
    }
}

// ---- Files ---------------------------------------------------------------------------------------------

private fun sizeText(n: Long) = if (n < 1_048_576) "${maxOf(1, (n + 512) / 1024)} KB" else "%.1f MB".format(n / 1_048_576.0)

private const val MOST_TO_SHOW = 20L * 1024 * 1024

/** Files on an entry. Opened here in memory: pictures and text show on this secure screen, and
 *  nothing decrypted is written anywhere unless you pick where to save a copy. */
@Composable
private fun AttachmentsPanel(item: Item, canEdit: Boolean, onFromFiles: () -> Unit) {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val list = item.body.attachments
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var preview by remember { mutableStateOf<Pair<AttachmentRef, ByteArray>?>(null) }
    var saving by remember { mutableStateOf<AttachmentRef?>(null) }

    fun <T> work(start: String, block: () -> T, done: (T) -> Unit = {}) {
        busy = start
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { withSession(client, block) } }
            busy = null
            r.onSuccess(done).onFailure { error = errorText(it) }
        }
    }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val ref = saving
        saving = null
        if (uri != null && ref != null) work("Saving ${ref.name}…", {
            ctx.contentResolver.openOutputStream(uri, "wt")!!.use { out ->
                Attachments.download(client.api, item.vaultId, item.id, ref, { out.write(it) }) { d, t -> busy = "Saving ${ref.name}: $d of $t MB" }
            }
        }) { desk.say("Saved") }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            val name = displayName(ctx, uri)
            work("Encrypting $name…", {
                val size = ctx.contentResolver.openAssetFileDescriptor(uri, "r")!!.use { it.length }.takeIf { it >= 0 } ?: throw IllegalStateException("That file's size can't be read.")
                ctx.contentResolver.openInputStream(uri)!!.use { input ->
                    client.addAttachment(item.id, name, ctx.contentResolver.getType(uri), size, Attachments.streamReader(input, size)) { d, t -> busy = "Uploading $name: $d of $t MB" }
                }
            }) { scope.launch { desk.reread() } }
        }
    }
    fun open(a: AttachmentRef) {
        if (a.size > MOST_TO_SHOW) {
            error = "That's too big to show here. Save a copy instead."
            return
        }
        work("Opening ${a.name}…", {
            val out = java.io.ByteArrayOutputStream()
            Attachments.download(client.api, item.vaultId, item.id, a, { out.write(it) }) { d, t -> busy = "Opening ${a.name}: $d of $t MB" }
            out.toByteArray()
        }) { preview = a to it }
    }
    if (list.isEmpty() && !canEdit) return
    Lines {
        list.forEachIndexed { n, a ->
            LineRow(a.name, Modifier.testTag("attachment-${a.name}"), Marks.Clip, sizeText(a.size), first = n == 0, end = {
                IconPress(Marks.Download, "Save ${a.name}", Modifier.testTag("attachment-save")) {
                    saving = a
                    saver.launch(a.name)
                }
                if (canEdit) IconPress(Marks.Trash, "Remove ${a.name}", Modifier.testTag("attachment-delete")) {
                    desk.question = Question("Remove ${a.name}?", "The file is deleted for good. It isn't kept in Recently deleted.", "Remove", danger = true) { work("Removing ${a.name}…", { client.removeAttachment(item.id, a) }) { scope.launch { desk.reread() } } }
                }
            }) { open(a) }
        }
        if (canEdit) {
            if (list.isNotEmpty()) HorizontalDivider()
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(8.dp), Arrangement.spacedBy(4.dp)) {
                TextButton({ picker.launch(arrayOf("*/*")) }, Modifier.testTag("attachment-add"), busy == null) {
                    Icon(Marks.Clip, null, Modifier.size(18.dp))
                    Text("Attach a file")
                }
                TextButton(onFromFiles, Modifier.testTag("attachment-from-files"), busy == null) { Text("From Files") }
            }
        }
        busy?.let { Box(Modifier.testTag("attachment-busy").padding(start = 12.dp, bottom = 12.dp)) { Working(it) } }
    }
    error?.let { ErrorCard(it) }
    preview?.let { (ref, bytes) ->
        Card(Modifier.fillMaxWidth().testTag("attachment-preview")) {
            Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(ref.name, Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconPress(Marks.Close, "Close ${ref.name}", Modifier.testTag("attachment-close")) { preview = null }
            }
            val image = remember(bytes) { if (ref.mime?.startsWith("image/") == true) runCatching { android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }.getOrNull() else null }
            val asText = remember(bytes) { if (image == null && bytes.size <= 256 * 1024) runCatching { fromUtf8(bytes) }.getOrNull() else null }
            when {
                image != null -> Image(image, ref.name, Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth)
                asText != null -> Text(asText, Modifier.testTag("attachment-text").padding(start = 16.dp, end = 16.dp, bottom = 16.dp), fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                else -> Text("This kind of file can't be shown here. Save a copy to open it in another app.", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp))
            }
        }
    }
}
