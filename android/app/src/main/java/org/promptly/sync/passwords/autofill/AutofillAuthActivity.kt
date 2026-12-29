// What opens when a suggestion is picked. Unlocks if needed, checks the match again against
// the decrypted item (the index could be stale), asks where the plan says to ask, and only
// then returns the values. Everything it's told comes from our own service through a
// mutable PendingIntent the system fills in, and none of it is a secret.
package org.promptly.sync.passwords.autofill

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.service.autofill.Dataset
import android.view.WindowManager
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import org.promptly.sync.passwords.ui.Button
import androidx.compose.material3.CircularProgressIndicator
import org.promptly.sync.passwords.ui.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import org.promptly.sync.passwords.ui.OutlinedButton
import org.promptly.sync.passwords.ui.OutlinedTextField
import androidx.compose.material3.Text
import org.promptly.sync.passwords.ui.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.passwords.Clip
import org.promptly.sync.passwords.Links
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.ApiError
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.LoginUrl
import org.promptly.sync.passwords.core.MailCode
import org.promptly.sync.passwords.core.MailCodes
import org.promptly.sync.passwords.core.Match
import org.promptly.sync.passwords.core.RankedCode
import org.promptly.sync.passwords.core.Totp
import org.promptly.sync.passwords.ui.ConfirmIdentityPane
import org.promptly.sync.passwords.ui.ErrorCard
import org.promptly.sync.passwords.ui.LookalikeWarning
import org.promptly.sync.passwords.ui.PwTheme
import org.promptly.sync.passwords.ui.SensitiveWhile
import org.promptly.sync.passwords.ui.UnlockPane
import org.promptly.sync.passwords.ui.errorText
import org.promptly.sync.passwords.ui.hardenWindow
import org.promptly.sync.passwords.ui.toast
import org.promptly.sync.passwords.ui.withSession

class AutofillAuthActivity : FragmentActivity() {
    private lateinit var mode: String
    private var itemId: String? = null
    private lateinit var target: FillTarget
    private var downgrade = false

    /** Offered on the app's name alone (A75): treated as a login the person searched for and
     *  picked, so the app is checked and asked about before anything fills. */
    private var guess = false
    private var frameDomain: String? = null
    private lateinit var usernames: ArrayList<AutofillId>
    private lateinit var passwords: ArrayList<AutofillId>
    private lateinit var newPasswords: ArrayList<AutofillId>
    private lateinit var otps: ArrayList<AutofillId>
    private lateinit var cardIds: ArrayList<AutofillId>
    private lateinit var cardKeys: ArrayList<String>
    private lateinit var identityIds: ArrayList<AutofillId>
    private lateinit var identityKeys: ArrayList<String>
    private val optionsFor = HashMap<AutofillId, List<String>>()

    // Out here, not in the composition, so a lock can drop what's held even with the window stopped,
    // when Compose isn't running.
    private var step by mutableStateOf<Step>(Step.Pick)

    // Said "fill anyway" to the lookalike warning, for this one fill.
    private var lookalikeCleared by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        hardenWindow(this)
        Pw.init(this)
        Pw.lockIfExpired()
        val i = intent
        mode = i.getStringExtra(EXTRA_MODE) ?: run {
            finish()
            return
        }
        itemId = i.getStringExtra(EXTRA_ITEM)
        target = readTarget(i)
        downgrade = i.getBooleanExtra(EXTRA_DOWNGRADE, false)
        guess = i.getBooleanExtra(EXTRA_GUESS, false)
        frameDomain = i.getStringExtra(EXTRA_FRAME)
        usernames = ids(i, EXTRA_USERNAMES)
        passwords = ids(i, EXTRA_PASSWORDS)
        newPasswords = ids(i, EXTRA_NEW_PASSWORDS)
        otps = ids(i, EXTRA_OTPS)
        cardIds = ids(i, EXTRA_CARD_IDS)
        cardKeys = i.getStringArrayListExtra(EXTRA_CARD_KEYS) ?: ArrayList()
        identityIds = ids(i, EXTRA_IDENTITY_IDS)
        identityKeys = i.getStringArrayListExtra(EXTRA_IDENTITY_KEYS) ?: ArrayList()
        val optionIds = ids(i, EXTRA_OPTION_IDS)
        val optionValues = i.getStringArrayListExtra(EXTRA_OPTION_VALUES) ?: ArrayList()
        optionIds.forEachIndexed { at, id -> optionsFor[id] = optionValues.getOrElse(at) { "" }.split('\u0001') }
        setResult(RESULT_CANCELED)
        step = if (Pw.unlocked) Step.Pick else Step.Unlock
        lifecycleScope.launch { Pw.unlockedFlow.collect { if (!Pw.unlocked) lockedOut() } }
        setContent { PwTheme { Flow() } }
    }

    /** The vault locked while this was open: whatever was decided, and the item it was about, goes. */
    private fun lockedOut() {
        step = Step.Unlock
        lookalikeCleared = false
        justProved = false
    }

    /** The vault was unlocked in this window a moment ago, by a biometric or the vault password.
     *  That's the proof an "ask again" item wants too, so it isn't asked for twice (A74). */
    private var justProved = false

    /** It can have been a while, and Android's timer doesn't tick in deep sleep. */
    override fun onStart() {
        super.onStart()
        Pw.lockIfExpired()
        if (!Pw.unlocked) lockedOut()
    }

    /** A fill unlocks the vault with no app of ours in front, so "Lock after: Leaving" counts here too. */
    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) Pw.onBackgrounded()
    }

    private fun ids(i: Intent, key: String): ArrayList<AutofillId> {
        @Suppress("DEPRECATION")
        return i.getParcelableArrayListExtra<AutofillId>(key) ?: ArrayList()
    }

    private sealed class Step {
        data object Unlock : Step()
        data object Pick : Step()
        data class Confirm(val item: Item, val title: String, val detail: String, val remember: Boolean, val fields: List<String> = emptyList()) : Step()
        data class Reprompt(val item: Item) : Step()
        data class Lookalike(val item: Item, val picked: Boolean, val looksLike: String) : Step()
        data class Fail(val text: String) : Step()
    }

    @Composable
    private fun Flow() {
        // Here to recompose on a lock. `shown` is what counts, should the collector not have got there.
        Pw.unlockedFlow.collectAsState().value
        val shown = if (Pw.unlocked) step else Step.Unlock
        val scope = rememberCoroutineScope()

        fun deliver(item: Item) {
            if (!Pw.unlocked) {
                lockedOut()
                return
            }
            val dataset = buildDataset(item.body)
            if (dataset == null) {
                step = Step.Fail("This item has nothing to fill here.")
                return
            }
            Pw.markUsed(item.id)
            val totp = item.body.totp
            if (mode == MODE_LOGIN && totp != null && otps.isEmpty() && Pw.prefs.copyTotpAfterFill && Pw.client()?.canReveal(item.vaultId) == true) {
                runCatching {
                    Clip.copySecret(this, "2FA code", Totp.code(totp))
                    toast(this, "2FA code copied")
                }
            }
            setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset))
            finish()
        }

        fun afterChecks(item: Item) {
            if (!Pw.unlocked) lockedOut() else if (item.body.reprompt && !justProved) step = Step.Reprompt(item) else {
                justProved = false
                deliver(item)
            }
        }

        /** Writing to the vault, off the main thread, can meet a lock on the way. */
        suspend fun remembering(block: () -> Item): Item? = withContext(Dispatchers.IO) { runCatching(block) }.getOrElse { e ->
            if (Pw.unlocked) step = Step.Fail(errorText(e)) else lockedOut()
            null
        }

        /** Worked out here from the decrypted vault, whatever the index said when it was offered. */
        fun lookalike(item: Item?): String? {
            if (lookalikeCleared) return null
            val c = Pw.client() ?: return null
            val host = when (val t = target) {
                is FillTarget.Web -> if (item != null && t.matchItems(listOf(item)).isNotEmpty()) return null else t.host
                is FillTarget.App -> {
                    if (item != null && !spillsTo(t, item.body.urls)) return null
                    t.claimedDomain?.substringBefore(':') ?: return null
                }
            }
            // Locked between looking and asking: nothing fills from here, as deliver checks too.
            return Match.lookalikeAmong(host, AutofillIndex.savedDomainsOf(runCatching { c.allItems() }.getOrElse { return null }))
        }

        /** The item's real rules, now that it's decrypted. */
        fun check(item: Item, picked: Boolean) {
            if (!Pw.unlocked) {
                lockedOut()
                return
            }
            val t = target
            val onPage = (t as? FillTarget.Web)?.matchItems(listOf(item))?.firstOrNull()
            val isMatch = when (t) {
                is FillTarget.Web -> onPage != null || mode == MODE_CARD || mode == MODE_IDENTITY
                is FillTarget.App -> mode == MODE_CARD || mode == MODE_IDENTITY || appLinked(item, t)
            }
            val looks = if (isMatch || picked) lookalike(item) else null
            if (looks != null) {
                step = Step.Lookalike(item, picked, looks)
                return
            }
            val where = when (t) {
                is FillTarget.Web -> t.domain
                // An app picks its own label, so the package goes beside it.
                is FillTarget.App -> "${appLabel(this, t.pkg)} (${t.pkg})"
            }
            when {
                !isMatch && !picked -> step = Step.Fail("This login isn't saved for $where any more.")
                // Past the warning there's nothing to add, and no remembering a lookalike.
                !isMatch && t is FillTarget.Web && !lookalikeCleared -> step = Step.Confirm(item, "Fill on $where?", "\"${item.body.title}\" isn't saved for $where. Check the address before you go on.", true)
                !isMatch && t is FillTarget.App -> scope.launch {
                    // Past a lookalike warning it fills once, and no site's word makes it remembered (A35).
                    val once = lookalikeCleared
                    val viaLinks = withContext(Dispatchers.IO) { siteLinksApp(item, t) }
                    if (!Pw.unlocked) {
                        lockedOut()
                    } else if (viaLinks) {
                        afterChecks(if (once) item else remembering { rememberApp(item, t) } ?: return@launch)
                    } else {
                        val claim = t.claimedDomain?.let { " It's showing a page that says it's from $it, which an app can't prove." } ?: ""
                        step = Step.Confirm(item, "Fill in $where?", "\"${item.body.title}\" isn't linked to this app, and its site doesn't list it.$claim Only go on if you trust this app.", !once)
                    }
                }
                t is FillTarget.Web && !t.schemeKnown -> step = Step.Confirm(item, "Is this page secure?", "This browser didn't say whether $where is http or https. If it's http, anyone on the network could read this.", false)
                downgrade || onPage?.downgrade == true -> step = Step.Confirm(item, "Not a secure page", "$where is http, and this login was saved for https. Anyone on the network could read it.", false)
                t is FillTarget.App && (mode == MODE_LOGIN || mode == MODE_OTP || mode == MODE_PICK) && spillsTo(t, item.body.urls) ->
                    step = Step.Confirm(item, "This app is showing a web page", "$where is showing a page from ${t.claimedDomain}, and \"${item.body.title}\" isn't saved for that site. Only fill it if you expected to sign in there.", false)
                frameDomain != null -> step = Step.Confirm(item, "A form inside another site", "This form comes from $frameDomain, inside the page you're on. Only fill it if you expected that.", false)
                mode == MODE_CARD -> step = Step.Confirm(item, "Fill this card?", "\"${item.body.title}\" into $where.", false, fieldsFilled(item.body))
                mode == MODE_IDENTITY -> step = Step.Confirm(item, "Fill this identity?", "\"${item.body.title}\" into $where.", false, fieldsFilled(item.body))
                else -> afterChecks(item)
            }
        }

        LaunchedEffect(shown) {
            if (shown is Step.Pick && itemId != null) {
                val item = runCatching { Pw.client()?.get(itemId!!) }.getOrElse {
                    lockedOut()
                    return@LaunchedEffect
                }
                if (item == null) step = Step.Fail("That item isn't in your vault any more.") else check(item, guess)
            }
            Pw.touch()
        }

        when (val s = shown) {
            Step.Unlock -> UnlockPane(this, "Unlock to fill", { step = Step.Pick }, { finish() }, onProof = { justProved = true })
            Step.Pick -> if (mode == MODE_MAIL_CODE || mode == MODE_MAIL_LINK) MailPane(lookalike(null)) else if (itemId != null) Busy() else {
                // Nothing from the vault shows behind this.
                val looks = remember(lookalikeCleared) { lookalike(null) }
                if (looks != null) LookalikeWarning(pageName(), looks, emptyList(), "Choose a login anyway", { finish() }) { lookalikeCleared = true }
                else PickPane { check(it, true) }
            }
            is Step.Confirm -> ConfirmPane(s) { remember ->
                scope.launch {
                    afterChecks(if (remember) remembering { rememberTarget(s.item) } ?: return@launch else s.item)
                }
            }
            is Step.Reprompt -> ConfirmIdentityPane(this, "Confirm it's you", s.item.body.title, true, { deliver(s.item) }, { finish() })
            is Step.Lookalike -> LookalikeWarning(pageName(), s.looksLike, fieldsFilled(s.item.body), "Fill anyway", { finish() }) {
                lookalikeCleared = true
                check(s.item, s.picked)
            }
            is Step.Fail -> Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                ErrorCard(s.text)
                Button(onClick = { finish() }) { Text("Close") }
            }
        }
    }

    /** Text from someone's email, in rows a person reads and picks from. Nothing here fills or opens by
     *  itself, however few rows there are, and a sender that isn't this site gets no row at all. */
    @Composable
    private fun MailPane(looksLike: String?) {
        val c = Pw.client()!!
        var codes by remember { mutableStateOf<List<MailCode>?>(null) }
        var error by remember { mutableStateOf<String?>(null) }
        var confirming by remember { mutableStateOf<RankedCode?>(null) }
        var askedFor by remember { mutableStateOf<String?>(null) }
        if (looksLike != null) {
            Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                ErrorCard("${pageName()} looks like $looksLike, but it's a different site, so no codes are offered here.")
                Button(onClick = { finish() }, Modifier.testTag("mail-close")) { Text("Close") }
            }
            return
        }
        LaunchedEffect(Unit) {
            // Only while this is on screen, and not at all once it's locked.
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (Pw.unlocked) {
                    val r = withContext(Dispatchers.IO) { runCatching { withSession(c) { c.api.mailCodes() } } }
                    // In flight across a lock: whatever it brought isn't for now.
                    if (!Pw.unlocked) break
                    r.onSuccess {
                        codes = it
                        error = null
                    }.onFailure { e ->
                        error = if (e is ApiError && e.status == 403) "This phone isn't connected for email codes yet. Open Passwords, then Settings, Email codes." else errorText(e)
                    }
                    delay(5000)
                }
            }
        }
        val ranked = remember(codes) {
            val list = codes ?: emptyList()
            // During composition, so a lock on another thread is an empty list and not a crash.
            val all = runCatching { c.allItems() }.getOrDefault(emptyList())
            val saved = AutofillIndex.savedDomainsOf(all)
            val now = System.currentTimeMillis() + c.serverTimeOffsetMs
            when (val t = target) {
                is FillTarget.Web -> MailCodes.rank(list, t.url, saved, now)
                is FillTarget.App -> MailCodes.rankForSites(list, all.filter { it.body.kind == "login" && appLinked(it, t) }.flatMapTo(HashSet()) { Match.savedDomainsOf(it.body.urls) }, saved, now)
            }.filter { MailCodes.fresh(it) }
        }
        val pick = confirming
        if (pick != null) {
            LinkConfirm(pick) { confirming = null }
            return
        }
        val code = askedFor
        val insecure = MailOffer.insecure(target)
        if (code != null && insecure != null) {
            MailInsecure(insecure, { askedFor = null }) { fillCode(code) }
            return
        }
        val wantCodes = mode == MODE_MAIL_CODE && otps.isNotEmpty()
        val here = ranked.filter { it.matches }
        val codeRows = if (wantCodes) here.filter { it.mail.code != null } else emptyList()
        val linkRows = here.filter { MailCodes.linkIsSafe(it.mail) }
        val others = if (wantCodes) MailCodes.otherSenders(ranked) else emptyList()
        SensitiveWhile(codeRows.isNotEmpty())
        Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(if (wantCodes) "Codes from your email" else "Sign-in links from your email", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
            Text("Only mail from this site's own address shows here, and nothing happens until you pick it. A From line can be forged, so only use one you just asked for.", style = MaterialTheme.typography.bodySmall)
            error?.let { ErrorCard(it) }
            for (r in codeRows) {
                Column(Modifier.fillMaxWidth().clickable { if (insecure != null) askedFor = r.mail.code else fillCode(r.mail.code!!) }.padding(vertical = 10.dp).testTag("mail-code-${r.mail.fromDomain}")) {
                    Text("Code from ${r.mail.fromDomain}: ${r.mail.code}", fontWeight = FontWeight.Medium)
                    Text(MailCodes.agoText(r.agoSeconds), style = MaterialTheme.typography.bodySmall)
                }
                HorizontalDivider()
            }
            for (r in linkRows) {
                OutlinedButton(onClick = { confirming = r }, Modifier.fillMaxWidth().testTag("mail-link-${r.mail.fromDomain}")) { Text("Open sign-in link from ${r.mail.fromDomain}") }
            }
            if (codes != null && codeRows.isEmpty() && linkRows.isEmpty()) Text("Nothing from this site in the last ten minutes. This keeps looking while it's open.", Modifier.testTag("mail-none"))
            if (codes == null && error == null) CircularProgressIndicator()
            for (d in others) Text("$d has a code. It isn't from this site, so it isn't offered here.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("mail-other-$d"))
            TextButton(onClick = { finish() }, Modifier.testTag("mail-close")) { Text("Close") }
        }
    }

    /** A code is a secret like a password, and asks the same question a login does on the same page.
     *  A sign-in link doesn't: it opens in the browser, not on this page. */
    @Composable
    private fun MailInsecure(why: MailOffer.Insecure, onNo: () -> Unit, onYes: () -> Unit) {
        val where = (target as? FillTarget.Web)?.domain ?: ""
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp).testTag("mail-insecure"), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(if (why == MailOffer.Insecure.HTTP) "Not a secure page" else "Is this page secure?", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
            Text(if (why == MailOffer.Insecure.HTTP) "$where is http. Anyone on the network could read this code." else "This browser didn't say whether $where is http or https. If it's http, anyone on the network could read this code.", style = MaterialTheme.typography.bodyMedium)
            Button(onClick = onNo, Modifier.fillMaxWidth().testTag("mail-insecure-no")) { Text("Don't fill") }
            OutlinedButton(onClick = onYes, Modifier.fillMaxWidth().testTag("mail-insecure-yes")) { Text("Fill anyway") }
        }
    }

    /** A link goes somewhere at once, so it asks, with the safe choice first and the other held back
     *  for a moment, by the same rule as the lookalike warning. */
    @Composable
    private fun LinkConfirm(r: RankedCode, onNo: () -> Unit) {
        val host = remember(r) { MailCodes.linkHost(r.mail) }
        var armed by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) {
            delay(600)
            armed = true
        }
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp).testTag("mail-link-confirm"), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("Open this sign-in link?", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
            Text("An email from ${r.mail.fromDomain}, ${MailCodes.agoText(r.agoSeconds)}. It opens $host in your browser, and signs in whoever opens it.", Modifier.testTag("mail-link-where"))
            Text("A From line can be forged. If you didn't just ask this site for a link, don't open it.", style = MaterialTheme.typography.bodyMedium)
            Button(onClick = onNo, Modifier.fillMaxWidth().testTag("mail-link-no")) { Text("Don't open it") }
            OutlinedButton(onClick = {
                val link = r.mail.link
                if (link != null && MailCodes.linkIsSafe(r.mail)) Links.open(this@AutofillAuthActivity, link)
                finish()
            }, enabled = armed && host != null, modifier = Modifier.fillMaxWidth().testTag("mail-link-yes")) { Text("Open it") }
        }
    }

    /** Only ever from a tap on its row. */
    private fun fillCode(code: String) {
        if (!Pw.unlocked) {
            lockedOut()
            return
        }
        val out = Dataset.Builder()
        val boxes = MailCodes.forBoxes(code, otps.size)
        if (boxes != null) otps.forEachIndexed { i, id -> out.setValue(id, AutofillValue.forText(boxes[i])) }
        else out.setValue(otps.first(), AutofillValue.forText(MailCodes.forOneBox(code)))
        setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, out.build()))
        finish()
    }

    @Composable
    private fun Busy() {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp)) { CircularProgressIndicator() }
    }

    @Composable
    private fun ConfirmPane(s: Step.Confirm, onYes: (remember: Boolean) -> Unit) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(s.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
            Text(s.detail, style = MaterialTheme.typography.bodyMedium)
            if (s.fields.isNotEmpty()) Text("It will fill: ${s.fields.joinToString(", ")}.", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag("confirm-fields"))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { onYes(false) }, modifier = Modifier.testTag("confirm-fill")) { Text("Fill") }
                if (s.remember) OutlinedButton(onClick = { onYes(true) }, modifier = Modifier.testTag("confirm-remember")) { Text("Fill and remember") }
                TextButton(onClick = { finish() }, modifier = Modifier.testTag("confirm-cancel")) { Text("Cancel") }
            }
        }
    }

    @Composable
    private fun PickPane(onPick: (Item) -> Unit) {
        var query by remember { mutableStateOf("") }
        val c = Pw.client()!!
        val hits = remember(query) {
            runCatching { if (query.isBlank()) c.allItems() else c.search(query) }.getOrDefault(emptyList()).filter { it.body.kind == "login" }
        }
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(query, { query = it }, label = { Text("Search your logins") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("pick-search"))
            LazyColumn(Modifier.weight(1f)) {
                items(hits, key = { it.id }) { item ->
                    Column(Modifier.fillMaxWidth().clickable { onPick(item) }.padding(vertical = 10.dp).testTag("pick-${item.body.title}")) {
                        Text(item.body.title)
                        item.body.username?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    }
                    HorizontalDivider()
                }
            }
            TextButton(onClick = { finish() }) { Text("Cancel") }
        }
    }

    private fun pageName(): String = when (val t = target) {
        is FillTarget.Web -> t.domain
        is FillTarget.App -> t.claimedDomain ?: ""
    }

    private fun appLinked(item: Item, t: FillTarget.App): Boolean {
        val cert = t.cert ?: return false
        return item.body.urls.any { u ->
            val a = Match.parseAppUrl(u.url)
            if (a != null) {
                a.pkg == t.pkg && a.cert == cert
            } else {
                val base = Match.hostOf(u.url)?.let { Match.baseDomain(it) }
                base != null && Match.modeOf(u, item.body.match) != "never" && AssetLinks.cached(t.pkg, cert, base) == true
            }
        }
    }

    /** Does a site on this login's list name this app? Over the network, once it's picked. */
    private fun siteLinksApp(item: Item, t: FillTarget.App): Boolean {
        val cert = t.cert ?: return false
        return item.body.urls.any { u ->
            if (u.url.startsWith(Match.APP_SCHEME) || Match.modeOf(u, item.body.match) == "never") return@any false
            val base = Match.hostOf(u.url)?.let { Match.baseDomain(it) } ?: return@any false
            AssetLinks.check(t.pkg, cert, base) == true
        }
    }

    private fun rememberApp(item: Item, t: FillTarget.App): Item {
        val cert = t.cert ?: return item
        val c = Pw.client()!!
        val updated = c.update(item.id, item.body.withUrls(item.body.urls + Match.appUrl(t.pkg, cert)))
        runCatching { c.sync() }
        return updated
    }

    private fun rememberTarget(item: Item): Item {
        val c = Pw.client()!!
        return when (val t = target) {
            is FillTarget.App -> rememberApp(item, t)
            is FillTarget.Web -> {
                val updated = c.update(item.id, item.body.withUrls(item.body.urls + LoginUrl("${t.scheme}://${t.domain}")))
                runCatching { c.sync() }
                updated
            }
        }
    }

    /** What a card or identity would put on the page, in words, for the confirm screen. */
    private fun fieldsFilled(b: ItemBody): List<String> = when (mode) {
        MODE_CARD -> cardKeys.mapNotNull { k ->
            when (k) {
                "number" -> "card number".takeIf { b.str("cardNumber") != null }
                "cvv" -> "security code".takeIf { b.str("cardCvv") != null }
                "name" -> "name on the card".takeIf { b.str("cardholder") != null }
                "month", "year", "exp" -> "expiry".takeIf { b.text("cardExpMonth").isNotEmpty() || b.text("cardExpYear").isNotEmpty() }
                else -> null
            }
        }
        MODE_IDENTITY -> identityKeys.mapNotNull { k ->
            when (k) {
                "fullName" -> "full name".takeIf { listOf("firstName", "middleName", "lastName").any { n -> b.str(n) != null } }
                "firstName" -> "first name".takeIf { b.str(k) != null }
                "middleName" -> "middle name".takeIf { b.str(k) != null }
                "lastName" -> "last name".takeIf { b.str(k) != null }
                "address1", "address2" -> "address".takeIf { b.str(k) != null }
                else -> k.takeIf { b.str(k) != null }
            }
        }
        else -> listOfNotNull(
            "username".takeIf { usernames.isNotEmpty() && (b.username ?: b.str("email")) != null },
            "password".takeIf { passwords.isNotEmpty() && b.password != null },
            "new password".takeIf { newPasswords.isNotEmpty() && b.str("pendingPassword") != null },
        )
    }.distinct()

    private fun valueFor(id: AutofillId, text: String): AutofillValue {
        val opts = optionsFor[id] ?: return AutofillValue.forText(text)
        val at = opts.indexOfFirst { it.equals(text, true) || it.trimStart('0') == text.trimStart('0') }
        return if (at >= 0) AutofillValue.forList(at) else AutofillValue.forText(text)
    }

    private fun buildDataset(b: ItemBody): Dataset? {
        val out = Dataset.Builder()
        var any = false
        fun put(id: AutofillId, text: String?) {
            if (text.isNullOrEmpty()) return
            out.setValue(id, valueFor(id, text))
            any = true
        }
        when (mode) {
            MODE_OTP -> {
                val cfg = b.totp ?: return null
                // An imported secret can be anything, and code() throws on what it can't read.
                val code = runCatching { Totp.code(cfg) }.getOrNull() ?: return null
                // Split boxes, one digit each, get one digit each.
                if (otps.size > 1 && otps.size == code.length) otps.forEachIndexed { i, id -> put(id, code[i].toString()) } else otps.firstOrNull()?.let { put(it, code) }
            }
            MODE_CARD -> cardIds.forEachIndexed { i, id ->
                val month = b.text("cardExpMonth")
                val year = b.text("cardExpYear")
                put(id, when (cardKeys.getOrNull(i)) {
                    "number" -> b.str("cardNumber")
                    "cvv" -> b.str("cardCvv")
                    "name" -> b.str("cardholder")
                    "month" -> month
                    "year" -> year
                    "exp" -> if (month.isNotEmpty() && year.isNotEmpty()) "${month.padStart(2, '0')}/${year.takeLast(2)}" else null
                    else -> null
                })
            }
            MODE_IDENTITY -> identityIds.forEachIndexed { i, id ->
                put(id, when (val k = identityKeys.getOrNull(i)) {
                    "fullName" -> listOfNotNull(b.str("firstName"), b.str("middleName"), b.str("lastName")).joinToString(" ").ifEmpty { null }
                    null -> null
                    else -> b.str(k)
                })
            }
            else -> {
                val user = b.username ?: b.str("email")
                usernames.forEach { put(it, user) }
                passwords.forEach { put(it, b.password) }
                // Changing it on the site: the new one was saved first, so this can't lose it.
                newPasswords.forEach { put(it, b.str("pendingPassword")) }
            }
        }
        return if (any) out.build() else null
    }

    companion object {
        const val MODE_LOGIN = "login"
        const val MODE_OTP = "otp"
        const val MODE_CARD = "card"
        const val MODE_IDENTITY = "identity"
        const val MODE_PICK = "pick"
        const val MODE_MAIL_CODE = "mail-code"
        const val MODE_MAIL_LINK = "mail-link"
        private const val EXTRA_MODE = "pw.mode"
        private const val EXTRA_ITEM = "pw.item"
        private const val EXTRA_KIND = "pw.target.kind"
        private const val EXTRA_DOMAIN = "pw.target.domain"
        private const val EXTRA_SCHEME = "pw.target.scheme"
        private const val EXTRA_SCHEME_KNOWN = "pw.target.scheme.known"
        private const val EXTRA_PKG = "pw.target.pkg"
        private const val EXTRA_CERT = "pw.target.cert"
        private const val EXTRA_DOWNGRADE = "pw.downgrade"
        private const val EXTRA_FRAME = "pw.frame"
        private const val EXTRA_GUESS = "pw.guess"
        private const val EXTRA_USERNAMES = "pw.ids.usernames"
        private const val EXTRA_PASSWORDS = "pw.ids.passwords"
        private const val EXTRA_NEW_PASSWORDS = "pw.ids.new-passwords"
        private const val EXTRA_OTPS = "pw.ids.otps"
        private const val EXTRA_CARD_IDS = "pw.ids.card"
        private const val EXTRA_CARD_KEYS = "pw.keys.card"
        private const val EXTRA_IDENTITY_IDS = "pw.ids.identity"
        private const val EXTRA_IDENTITY_KEYS = "pw.keys.identity"
        private const val EXTRA_OPTION_IDS = "pw.ids.options"
        private const val EXTRA_OPTION_VALUES = "pw.values.options"

        fun intent(context: Context, mode: String, itemId: String?, target: FillTarget, form: ParsedForm<AutofillId>, downgrade: Boolean, guess: Boolean = false): Intent {
            val i = Intent(context, AutofillAuthActivity::class.java)
                .putExtra(EXTRA_MODE, mode)
                .putExtra(EXTRA_ITEM, itemId)
                .putExtra(EXTRA_DOWNGRADE, downgrade)
                .putExtra(EXTRA_GUESS, guess)
                .putExtra(EXTRA_FRAME, form.frameDomain)
                .putParcelableArrayListExtra(EXTRA_USERNAMES, ArrayList(form.usernames))
                .putParcelableArrayListExtra(EXTRA_PASSWORDS, ArrayList(form.passwords))
                .putParcelableArrayListExtra(EXTRA_NEW_PASSWORDS, ArrayList(form.newPasswords))
                .putParcelableArrayListExtra(EXTRA_OTPS, ArrayList(form.otps))
                .putParcelableArrayListExtra(EXTRA_CARD_IDS, ArrayList(form.cards.values))
                .putStringArrayListExtra(EXTRA_CARD_KEYS, ArrayList(form.cards.keys))
                .putParcelableArrayListExtra(EXTRA_IDENTITY_IDS, ArrayList(form.identity.values))
                .putStringArrayListExtra(EXTRA_IDENTITY_KEYS, ArrayList(form.identity.keys))
                .putParcelableArrayListExtra(EXTRA_OPTION_IDS, ArrayList(form.options.keys))
                .putStringArrayListExtra(EXTRA_OPTION_VALUES, ArrayList(form.options.values.map { it.joinToString("\u0001") }))
            when (target) {
                is FillTarget.Web -> i.putExtra(EXTRA_KIND, "web").putExtra(EXTRA_DOMAIN, target.domain).putExtra(EXTRA_SCHEME, target.scheme).putExtra(EXTRA_SCHEME_KNOWN, target.schemeKnown).putExtra(EXTRA_PKG, target.pkg)
                is FillTarget.App -> i.putExtra(EXTRA_KIND, "app").putExtra(EXTRA_PKG, target.pkg).putExtra(EXTRA_CERT, target.cert).putExtra(EXTRA_DOMAIN, target.claimedDomain)
            }
            return i
        }

        private fun readTarget(i: Intent): FillTarget = if (i.getStringExtra(EXTRA_KIND) == "web") {
            FillTarget.Web(i.getStringExtra(EXTRA_DOMAIN)!!, i.getStringExtra(EXTRA_SCHEME) ?: "https", i.getStringExtra(EXTRA_PKG) ?: "", i.getBooleanExtra(EXTRA_SCHEME_KNOWN, false))
        } else {
            FillTarget.App(i.getStringExtra(EXTRA_PKG) ?: "", i.getStringExtra(EXTRA_CERT), i.getStringExtra(EXTRA_DOMAIN))
        }

        fun appLabel(context: Context, pkg: String): String = runCatching {
            context.packageManager.getApplicationLabel(context.packageManager.getApplicationInfo(pkg, 0)).toString()
        }.getOrDefault(pkg)
    }
}
