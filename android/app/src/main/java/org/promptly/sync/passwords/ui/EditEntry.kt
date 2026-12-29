// Adding and changing an entry. A new login is three boxes: what for, who you are there (filled in
// with the usual), and a password that's already made. Everything else opens when wanted.
package org.promptly.sync.passwords.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.CustomField
import org.promptly.sync.passwords.core.Generator
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.LoginUrl
import org.promptly.sync.passwords.core.Match
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Sites
import org.promptly.sync.passwords.core.Totp
import org.promptly.sync.passwords.core.TotpConfig
import org.promptly.sync.passwords.core.newBody
import org.promptly.sync.passwords.core.stable

/** A box for something secret: dots, with the eye beside it. */
@Composable
internal fun SecretBox(value: String, onChange: (String) -> Unit, label: String, tag: String, modifier: Modifier = Modifier.fillMaxWidth(), start: Boolean = false, area: Boolean = false, digits: Boolean = false) {
    var shown by remember { mutableStateOf(start) }
    SensitiveWhile(shown && value.isNotEmpty())
    NoKeyboardLearning {
        OutlinedTextField(
            value, onChange, modifier.testTag(tag), label = { Text(label) }, singleLine = !area, minLines = if (area) 3 else 1,
            trailingIcon = { Eyelet(shown, label.lowercase(), "$tag-show") { shown = it } },
            visualTransformation = if (shown) VisualTransformation.None else PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = if (digits) KeyboardType.NumberPassword else KeyboardType.Password, autoCorrectEnabled = false),
        )
    }
}

private val FIRST = listOf("login", "card", "document", "note")
private val SHORT = mapOf("document" to "ID")
private fun shortKind(k: String) = SHORT[k] ?: kindLabel(k)

private fun blank(kind: String, title: String, usual: String, folderId: String?): ItemBody {
    var b = newBody(kind, title).with("folderId" to folderId?.let { JsonPrimitive(it) })
    if (kind == "login") b = b.withText("username", usual).withText("password", Generator.forSite(Sites.from(title).url?.let { Match.hostOf(it) }))
    return b
}

@Composable
internal fun EditScreen(go: Go.Edit) {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    val id = go.id
    val usual = remember { Sites.usualName(desk.items.filter { client.isOwn(it.vaultId) }.map { it.body.username }) }
    val kept = remember { if (go.draft) desk.draft else null }
    val initial = remember {
        id?.let { client.get(it)?.body } ?: go.url?.let { u ->
            blank("login", "", go.username ?: usual, null).with("title" to JsonPrimitive(go.title ?: Sites.from(u).title)).withUrls(listOf(LoginUrl(u))).withText("password", if (go.username != null) null else Generator.forSite(Match.hostOf(u)))
        } ?: blank(kept?.body?.kind ?: go.kind, go.title ?: "", usual, go.folderId)
    }
    if (id != null && client.get(id) == null) {
        LaunchedEffect(Unit) { desk.back() }
        return
    }
    var body by remember { mutableStateOf(kept?.body ?: initial) }
    var target by remember { mutableStateOf(kept?.vaultId ?: go.vaultId ?: runCatching { client.personalVaultId() }.getOrNull()) }
    var made by remember { mutableStateOf(if (id == null) initial.password else null) }
    var picked by remember { mutableStateOf<Sites.Site?>(null) }
    var otp by remember { mutableStateOf(body.totp?.let { if (it.steam) Totp.toOtpauth(it) else it.secret } ?: "") }
    var tags by remember { mutableStateOf(body.tags.joinToString(", ")) }
    var more by remember { mutableStateOf(id != null && (initial.totp != null || !initial.notes.isNullOrEmpty()) || kept?.body?.let { it.totp != null || !it.notes.isNullOrEmpty() } == true) }
    var finer by remember { mutableStateOf(false) }
    var folderName by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var several by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val kind = body.kind
    val login = kind == "login"
    // Nobody types a card's brand by hand. It's there when something brought one along, and under More choices.
    val brand = !initial.str("cardBrand").isNullOrEmpty()
    val urls = body.urls
    val writable = desk.vaults.filter { (it.vault.role == "manage" || it.vault.role == "edit") && it.vault.id !in client.keyChanges && !client.isDirect(it.vault.id) }
    val name = remember { FocusRequester() }

    val dirty = remember(body) { kept != null || stable(JsonObject(body.fields)) != stable(JsonObject(initial.fields)) }
    val typed = dirty && (id != null || body.title != initial.title || (login && (body.password != made || (body.username ?: "") != (initial.takeIf { it.kind == "login" }?.username ?: usual))) || !body.notes.isNullOrEmpty() || otp.isNotEmpty() || (FIELDS[kind] ?: emptyList()).any { !body.str(it.key).isNullOrEmpty() })
    // A lock half-way mustn't lose it.
    SideEffect { Draft.typing = if (typed) Draft(id, target, body) else null }
    DisposableEffect(Unit) { onDispose { if (Pw.unlocked) Draft.typing = null } }

    val leave = {
        if (!typed || busy) desk.back()
        else desk.question = Question(if (id != null) "Throw your changes away?" else "Throw this away?", if (id != null) "What you changed in ${initial.title} isn't saved." else "It isn't saved yet.", "Throw away", "Keep editing", true) {
            if (kept != null) desk.dropDraft()
            desk.back()
        }
    }

    fun text(key: String, v: String) {
        body = body.withText(key, v)
    }

    fun setCode(raw: String) {
        otp = raw
        error = null
        several = false
        val t = raw.trim()
        body = body.withTotp(
            when {
                t.isEmpty() -> null
                t.startsWith("otpauth-migration:") -> {
                    several = true
                    null
                }
                t.startsWith("otpauth:") || t.startsWith("steam:") -> runCatching { Totp.parseOtpauth(t) }.onSuccess { if (!it.steam) otp = it.secret }.onFailure { error = it.message }.getOrNull()
                else -> TotpConfig(t.uppercase().filterNot { it.isWhitespace() })
            },
        )
    }

    fun changeKind(k: String) {
        body = blank(k, body.title, usual, go.folderId).withText("notes", body.notes)
        made = body.password
        otp = ""
        more = false
        error = null
    }

    fun again() {
        val pw = Generator.forSite(Match.hostOf(urls.firstOrNull()?.url ?: Sites.from(body.title).url ?: ""))
        made = pw
        body = body.withText("password", pw)
    }

    fun save() {
        if (busy) return
        if (body.title.isBlank()) {
            error = if (login) "What is it for?" else "Give it a name."
            runCatching { name.requestFocus() }
            return
        }
        if ((login || kind == "totp") && body.totp != null && !body.totp!!.steam) runCatching { Totp.base32Decode(body.totp!!.secret) }.onFailure {
            error = it.message
            return
        }
        busy = true
        error = null
        var done = body.with("title" to JsonPrimitive(body.title.trim())).withUrls(urls.filter { it.url.isNotBlank() }.map { it.copy(url = it.url.trim()) })
            .with("tags" to tags.split(',').map { it.trim() }.filter { it.isNotEmpty() }.distinct().let { l -> if (l.isEmpty()) null else JsonArray(l.map { JsonPrimitive(it) }) })
            .withCustomFields(body.customFields.filter { it.name.isNotBlank() || it.value.isNotEmpty() })
        if (id == null && login) {
            // "Netflix", "netflix.com": the name and the address follow from either.
            val from = Sites.from(picked?.takeIf { it.name == done.title }?.host ?: done.title)
            done = done.with("title" to JsonPrimitive(from.title))
            if (done.urls.isEmpty() && from.url != null) done = done.withUrls(listOf(LoginUrl(from.url)))
        }
        if (id == null && done.str("folderId") != null && client.get(done.str("folderId")!!) == null) done = done.with("folderId" to null)
        val into = target
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { if (id != null) client.update(id, done) else client.saveNew(into ?: client.personalVaultId(), done) } }
            busy = false
            r.onSuccess { saved ->
                Draft.typing = null
                if (kept != null) desk.dropDraft()
                desk.reread()
                if (id != null) {
                    desk.back()
                    desk.say("Saved")
                } else {
                    desk.swap(Go.Entry(saved.id))
                    val line = Show.mainLine(saved)
                    desk.say("${saved.body.title} saved", line?.let { l -> Offer("Copy ${l.label.lowercase()}") { desk.copy(saved, l.id) } })
                }
                desk.sync()
                desk.lookOver(after = 1500)
            }.onFailure { error = errorText(it) }
        }
    }

    Column(Modifier.fillMaxSize().imePadding().testTag("editor")) {
        BackHandler(onBack = leave)
        Row(Modifier.fillMaxWidth().heightIn(min = Tokens.hHead).padding(end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            IconPress(Marks.Close, "Leave this", Modifier.testTag("cancel"), ink.text, 22.dp, leave)
            Text(
                if (id != null) "Edit ${initial.title.ifEmpty { "entry" }}" else "New ${shortKind(kind).let { if (it.startsWith("ID") || it.startsWith("API") || it.startsWith("SSH") || it.startsWith("Wi")) it else it.replaceFirstChar { c -> c.lowercase() } }}",
                Modifier.weight(1f).padding(start = 4.dp, end = 8.dp).semantics { heading() }, style = MaterialTheme.typography.headlineSmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Button({ save() }, Modifier.testTag("save"), !busy) { Text(if (busy) "Saving…" else "Save") }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 32.dp), Arrangement.spacedBy(14.dp)) {
            go.note?.let { Notice(it, tone = Tone.Warn) }
            if (id == null && go.url == null) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                (FIRST + listOfNotNull(kind.takeIf { it !in FIRST })).forEach { k -> FilterChip(kind == k, { if (k != kind) changeKind(k) }, { Text(shortKind(k)) }, Modifier.testTag("kind-$k")) }
                MoreMenu("More kinds", CREATABLE.filter { it !in FIRST && it != kind }.map { k -> Choice(kindLabel(k), "kind-$k") { changeKind(k) } }, "kind-more")
            }
            error?.let { ErrorCard(it) }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    body.title, { v -> body = body.with("title" to JsonPrimitive(v)); picked = null }, Modifier.fillMaxWidth().focusRequester(name).testTag("edit-title"),
                    label = { Text(if (login && id == null) "Website or app" else "Name") }, placeholder = { Text(if (login) "Start typing, like Disney" else "") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                )
                val near = if (login && id == null && body.title != picked?.name) remember(body.title) { Sites.suggest(body.title, 3) } else emptyList()
                if (near.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp)) {
                    near.forEach { s ->
                        OutlinedButton({
                            picked = s
                            var b = body.with("title" to JsonPrimitive(s.name)).withUrls(listOf(LoginUrl("https://${s.host}")))
                            if (b.password == made) {
                                val pw = Generator.forSite(s.host)
                                made = pw
                                b = b.withText("password", pw)
                            }
                            body = b
                        }, Modifier.testTag("suggest-${s.host}")) {
                            Text(s.name)
                            Text(s.host, color = ink.textMuted, fontWeight = FontWeight.Normal)
                        }
                    }
                }
            }
            if (login || kind == "passkey" || kind == "totp") OutlinedTextField(body.username ?: "", { text("username", it) }, Modifier.fillMaxWidth().testTag("edit-username"), label = { Text("Username or email") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false, imeAction = ImeAction.Next))
            if (login) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        SecretBox(body.password ?: "", { text("password", it) }, if (made != null && body.password == made) "Password, made for you" else "Password", "edit-password", Modifier.weight(1f), start = id == null)
                        IconPress(Marks.Refresh, if (id != null) "Make a new password" else "Make another password", Modifier.testTag("edit-generate")) { again() }
                    }
                    if (!body.password.isNullOrEmpty() && body.password != made && body.password != initial.password) StrengthLine(body.password!!, listOf(body.username ?: "", body.title))
                }
                if (id != null || finer || go.url != null) Websites(urls) { body = body.withUrls(it) }
            }
            FieldBoxes(body, id == null, brand) { body = it }
            if (kind == "wifi") Pick("Security", listOf("WPA" to "WPA, WPA2 or WPA3", "WEP" to "WEP", "nopass" to "None"), body.str("wifiSecurity") ?: "WPA", "edit-wifi-security") { text("wifiSecurity", it) }
            if (kind == "totp" || (login && more)) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SecretBox(otp, ::setCode, "One-time code", "edit-totp", start = initial.totp == null)
                Small("Scan the square the site shows, or paste its setup key.", Modifier.padding(horizontal = 4.dp))
                OutlinedButton({ scanQr(ctx, { setCode(it) }, { error = it }) }, Modifier.testTag("edit-scan-totp")) {
                    Icon(Marks.Scan, null, Modifier.size(18.dp))
                    Text("Scan it")
                }
                if (several) Notice("That square holds several accounts at once. Bring them in under Settings, Bring in passwords.", tone = Tone.Warn, action = "Go there" to { desk.swap(Go.Transfer) })
            }
            if (!login || more) OutlinedTextField(body.notes ?: "", { text("notes", it) }, Modifier.fillMaxWidth().testTag("edit-notes"), label = { Text("Note") }, minLines = if (kind == "note") 8 else 3)
            if (login && !more) TextButton({ more = true }, Modifier.testTag("edit-more")) {
                Icon(Marks.Plus, null, Modifier.size(18.dp))
                Text("Add a code or a note")
            }
            TextButton({ finer = !finer }, Modifier.testTag("edit-finer").semantics { stateDescription = if (finer) "Open" else "Closed" }) {
                Icon(if (finer) Marks.Down else Marks.Next, null, Modifier.size(18.dp))
                Text("More choices")
            }
            Fold(finer) {
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    if (kind == "card" && !brand) OutlinedTextField(body.str("cardBrand") ?: "", { text("cardBrand", it) }, Modifier.fillMaxWidth().testTag("edit-cardBrand"), label = { Text("Brand") }, singleLine = true)
                    if (id == null && writable.size > 1) Pick("Vault", writable.map { it.vault.id to if (it.vault.kind == "personal") "Only mine" else it.displayName }, target ?: "", "edit-vault") { target = it }
                    if (login) {
                        val rule = Match.ITEM_MATCHES.firstOrNull { it.first == (body.match ?: "auto") } ?: Match.ITEM_MATCHES[0]
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Pick("Fill it in on", Match.ITEM_MATCHES.map { it.first to it.second }, rule.first, "edit-item-match") { m -> body = body.withText("match", m.takeIf { it != "auto" }) }
                            Small(rule.third, Modifier.padding(horizontal = 4.dp))
                        }
                        if (urls.size > 1) urls.forEachIndexed { n, u ->
                            if (u.url.isNotEmpty() && Match.parseAppUrl(u.url) == null) Pick("For ${u.url}", Match.URL_MATCHES.map { (it.first ?: "") to it.second }, u.match ?: "", "edit-url-match-$n") { m -> body = body.withUrls(urls.mapIndexed { i, x -> if (i == n) x.copy(match = m.ifEmpty { null }) else x }) }
                        }
                    }
                    val folders = desk.folders()
                    Pick("Folder", listOf("" to "None") + folders.map { it.id to it.body.title } + ("new" to "New folder…"), body.str("folderId")?.takeIf { f -> folders.any { it.id == f } } ?: "", "edit-folder") {
                        if (it == "new") folderName = true else text("folderId", it)
                    }
                    OutlinedTextField(tags, { v -> tags = v; body = body.with("tags" to v.split(',').map { it.trim() }.filter { it.isNotEmpty() }.let { l -> if (l.isEmpty()) null else JsonArray(l.map { JsonPrimitive(it) }) }) }, Modifier.fillMaxWidth().testTag("edit-tags"), label = { Text("Tags, with commas between") }, singleLine = true)
                    OwnFields(body.customFields, id == null) { body = body.withCustomFields(it) }
                    Lines {
                        SwitchRow("Ask for my vault password first", body.reprompt, "edit-reprompt", "Before it's shown, copied or filled in", first = true) { body = body.withFlag("reprompt", it) }
                        if (login) SwitchRow("Fill in as soon as the page opens", body.bool("autofillOnLoad"), "edit-onload", "In Promptly's browser, only on this exact site, over https") { body = body.withFlag("autofillOnLoad", it) }
                        if (login) SwitchRow("Show the site's own icon", body.bool("icon"), "edit-icon", "Your server fetches it, and sees the site's name then") { body = body.withFlag("icon", it) }
                    }
                }
            }
            if (login && id == null && !finer && body.title.isNotBlank() && urls.none { it.url.isNotEmpty() } && Sites.from(body.title).url == null) TextButton({ finer = true }) { Text("To have it filled in for you, add its website", color = ink.textMuted) }
        }
    }
    if (folderName) NameDialog("New folder", "", "Name", "Make it", "folder-name", { folderName = false }) { n ->
        desk.act({ desk.folders().firstOrNull { it.body.title == n } ?: client.saveNew(client.personalVaultId(), newBody("folder", n)) }) { body = body.withText("folderId", it.id) }
    }
}

@Composable
private fun Websites(urls: List<LoginUrl>, set: (List<LoginUrl>) -> Unit) {
    val list = urls.ifEmpty { listOf(LoginUrl("")) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        list.forEachIndexed { n, u ->
            val app = Match.parseAppUrl(u.url)
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (app != null) Column(Modifier.weight(1f).padding(horizontal = 4.dp, vertical = 8.dp)) {
                    Small("App on this phone")
                    Text(app.pkg)
                } else OutlinedTextField(u.url, { v -> set(list.mapIndexed { i, x -> if (i == n) x.copy(url = v) else x }) }, Modifier.weight(1f).testTag("edit-url-$n"), label = { Text(if (n == 0) "Website" else "Website ${n + 1}") }, placeholder = { Text("https://example.com") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
                if (list.size > 1 || app != null) IconPress(Marks.Trash, "Remove website ${n + 1}") { set(list.filterIndexed { i, _ -> i != n }) }
            }
        }
        TextButton({ set(list + LoginUrl("")) }, Modifier.testTag("edit-add-url")) {
            Icon(Marks.Plus, null, Modifier.size(18.dp))
            Text("Another website")
        }
    }
}

@Composable
private fun FieldBoxes(body: ItemBody, fresh: Boolean, brand: Boolean, set: (ItemBody) -> Unit) {
    val defs = (FIELDS[body.kind] ?: return).filter { brand || it.key != "cardBrand" }

    @Composable
    fun box(f: FieldDef, m: Modifier) {
        val v = body.str(f.key) ?: ""
        if (f.key == "expiresOn") DayBox(f.label, v, "edit-expiresOn", m) { set(body.withText(f.key, it)) }
        else if (f.secret) SecretBox(v, { set(body.withText(f.key, it)) }, f.label, "edit-${f.key}", m, start = fresh, area = f.area, digits = f.digits)
        else OutlinedTextField(v, { set(body.withText(f.key, it)) }, m.testTag("edit-${f.key}"), label = { Text(f.label) }, singleLine = !f.area, minLines = if (f.area) 3 else 1, keyboardOptions = KeyboardOptions(keyboardType = if (f.digits) KeyboardType.Number else KeyboardType.Text))
    }
    var n = 0
    while (n < defs.size) {
        val f = defs[n]
        val beside = defs.getOrNull(n + 1)?.takeIf { f.half && it.half }
        key(f.key) {
            if (beside != null) Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
                box(f, Modifier.weight(1f))
                box(beside, Modifier.weight(1f))
            } else box(f, Modifier.fillMaxWidth())
        }
        n += if (beside != null) 2 else 1
    }
}

@Composable
private fun OwnFields(list: List<CustomField>, fresh: Boolean, set: (List<CustomField>) -> Unit) {
    fun put(n: Int, f: CustomField) = set(list.mapIndexed { i, x -> if (i == n) f else x })
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        list.forEachIndexed { n, f ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(f.name, { put(n, f.copy(name = it)) }, Modifier.weight(1f).testTag("edit-custom-name-$n"), label = { Text("Name") }, singleLine = true)
                        IconPress(Marks.Trash, "Remove field ${n + 1}") { set(list.filterIndexed { i, _ -> i != n }) }
                    }
                    when (f.type) {
                        "boolean" -> Pick("Value", listOf("" to "Not said", "true" to "Yes", "false" to "No"), f.value, "edit-custom-$n") { put(n, f.copy(value = it)) }
                        "hidden" -> SecretBox(f.value, { put(n, f.copy(value = it)) }, "Value", "edit-custom-$n", start = fresh)
                        else -> OutlinedTextField(f.value, { put(n, f.copy(value = it)) }, Modifier.fillMaxWidth().testTag("edit-custom-$n"), label = { Text("Value") }, singleLine = true)
                    }
                    Pick("Kind", listOf("text" to "Shown", "hidden" to "Hidden", "boolean" to "Yes or no"), f.type, "edit-custom-type-$n") { put(n, f.copy(type = it, value = if (it == "boolean" || f.type == "boolean") "" else f.value)) }
                }
            }
        }
        TextButton({ set(list + CustomField("", "", "text")) }, Modifier.testTag("edit-add-field")) {
            Icon(Marks.Plus, null, Modifier.size(18.dp))
            Text("Add a field")
        }
    }
}

/** One of a few, on a line that opens them. */
@Composable
internal fun <T> Pick(label: String, options: List<Pair<T, String>>, value: T, tag: String, onPick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(Tokens.rBox)).background(ink.well).clickable(role = Role.DropdownList) { open = true }.testTag(tag).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Small(label)
                Text(options.firstOrNull { it.first == value }?.second ?: "", maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Icon(Marks.Down, null, Modifier.size(18.dp), tint = ink.textMuted)
        }
        Choices(open, options.map { (v, l) -> Choice(l, "$tag-${v.toString().ifEmpty { "none" }}", checked = v == value) { onPick(v) } }) { open = false }
    }
}

/** A day, picked from the phone's own calendar. */
@Composable
internal fun DayBox(label: String, value: String, tag: String, modifier: Modifier = Modifier.fillMaxWidth(), onPick: (String) -> Unit) {
    val ctx = LocalContext.current
    val now = runCatching { LocalDate.parse(value) }.getOrNull()
    Row(
        modifier.clip(RoundedCornerShape(Tokens.rBox)).background(ink.well).clickable(role = Role.Button) {
            val at = now ?: LocalDate.now()
            android.app.DatePickerDialog(ctx, { _, y, m, d -> onPick(LocalDate.of(y, m + 1, d).toString()) }, at.year, at.monthValue - 1, at.dayOfMonth).show()
        }.testTag(tag).heightIn(min = 56.dp).padding(start = 16.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Small(label)
            Text(if (now != null) Show.fullDate(value) else value.ifEmpty { "Pick a day" }, color = if (value.isEmpty()) ink.textMuted else ink.text)
        }
        if (value.isNotEmpty()) IconPress(Marks.Close, "No day", Modifier.testTag("$tag-clear"), size = 18.dp) { onPick("") }
    }
}
