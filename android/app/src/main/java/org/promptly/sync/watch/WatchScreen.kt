package org.promptly.sync.watch

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.promptly.sync.browser.ui.Act
import org.promptly.sync.browser.ui.Card
import org.promptly.sync.browser.ui.Flip
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Kind.MAIN
import org.promptly.sync.browser.ui.Kind.RISK
import org.promptly.sync.browser.ui.Line
import org.promptly.sync.browser.ui.Part
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look
import org.promptly.sync.clock.clockTime
import org.promptly.sync.clock.is24
import org.promptly.sync.watch.HealthConnect.Companion.There
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** What the screen's buttons do. */
class Does(
    val close: () -> Unit, val connect: () -> Unit, val flip: (Kind, Boolean) -> Unit, val more: (Boolean) -> Unit, val stop: () -> Unit, val now: () -> Unit, val history: () -> Unit,
    val background: () -> Unit, val android: () -> Unit, val google: () -> Unit, val store: () -> Unit, val health: () -> Unit, val devices: () -> Unit, val privacy: () -> Unit,
)

/** Something that needs its person: a sentence, and the one button that helps. */
internal class Notice(val title: String, val text: String, val button: String? = null, val act: () -> Unit = {})

internal fun notice(s: Seen, d: Does): Notice? = when {
    s.there == There.UPDATE -> Notice("Health Connect needs an update", "Google’s Health Connect holds what your watch measures. Install or update it, then come back here.", "Get Health Connect", d.store)
    s.there == There.NO -> Notice("This phone can’t do this", "Health Connect doesn’t work on this phone, and Promptly reads your watch through it.")
    s.problem != null -> Notice("That didn’t work", s.problem, "Open Health", d.health)
    s.server == null -> Notice("Link this phone first", "Open Health, and press Connect a watch there. That links this phone to your account.", "Open Health", d.health)
    s.on && s.state == State.NOT_ALLOWED -> Notice("Your server says not yet", "This phone was linked before it could bring readings. In Settings, open this phone and turn on “Bring readings to Health”.", "Open Settings", d.devices)
    s.on && s.state == State.NO_HEALTH -> Notice("Open Health once", "Your readings have nowhere to go until you have opened Health for the first time.", "Open Health", d.health)
    s.on && s.lost.size == s.kinds.size -> Notice("Android doesn’t let Promptly read this any more", "To allow it again, open Health Connect, then App permissions, then Promptly. What is already in Health stays there.", "Open Health Connect", d.android)
    s.refusals >= 2 && (!s.on || s.lost.isNotEmpty()) -> Notice("Android won’t ask again", "You can still allow it: open Health Connect, then App permissions, then Promptly.", "Open Health Connect", d.android)
    s.on && s.state == State.REFUSED -> Notice("Your server didn’t take it", "It may need an update before it can take readings from a watch.", "Try again", d.now)
    s.on && s.state == State.AWAY -> Notice("Can’t reach your server", "Nothing is lost. It goes as soon as there is a connection again.", "Try again", d.now)
    s.on && s.state == State.BUSY -> Notice("Health Connect didn’t answer", "Promptly tries again by itself.", "Try again", d.now)
    else -> null
}

/** How it goes on by itself, as it really is on this phone. */
internal fun pace(s: Seen): String = when {
    s.background -> "By itself a few times a day, and when you open Promptly."
    s.canBackground -> "Only when you open Promptly. Android doesn’t let it read while the app is closed."
    else -> "Only when you open Promptly. This phone can’t do it while the app is closed."
}

/** "Today, 6:40 am". A day's own number has no time. */
internal fun whenSaid(at: Long, day: Boolean, twentyFour: Boolean, today: LocalDate = LocalDate.now(), zone: ZoneId = ZoneId.systemDefault()): String {
    val d = Instant.ofEpochSecond(at).atZone(zone).toLocalDate()
    val name = when (d) {
        today -> "Today"
        today.minusDays(1) -> "Yesterday"
        else -> d.format(DateTimeFormatter.ofPattern(if (d.year == today.year) "d MMMM" else "d MMMM yyyy"))
    }
    return if (day) name else "$name, ${clockTime(twentyFour, at * 1000, zone)}"
}

internal fun ago(ms: Long, now: Long): String {
    val min = (now - ms) / 60_000
    return when {
        min < 2 -> "just now"
        min < 60 -> "$min minutes ago"
        min < 120 -> "an hour ago"
        min < 24 * 60 -> "${min / 60} hours ago"
        min < 48 * 60 -> "yesterday"
        else -> "${min / (24 * 60)} days ago"
    }
}

@Composable
fun WatchScreen(s: Seen, d: Does) {
    var stopping by rememberSaveable { mutableStateOf(false) }
    BackHandler { d.close() }
    val note = notice(s, d)
    val ready = s.there == There.YES && s.server != null
    Box(Modifier.fillMaxSize().background(look.bg).safeDrawingPadding(), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 560.dp).fillMaxSize()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Press(Icons.ArrowLeft, "Back", onClick = d.close)
                Words("Watch and phone", Type.head, Modifier.padding(start = 4.dp))
            }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 16.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                    Words(
                        when { !s.on -> "Let your watch fill in Health"; s.busy -> "Reading…"; s.lost.size == s.kinds.size -> "Not reading"; note != null -> "Waiting"; s.fine == 0L -> "Connected"; else -> "Read ${ago(s.fine, System.currentTimeMillis())}" },
                        Type.title.copy(fontSize = 26.sp, lineHeight = 33.sp), Modifier.semantics { heading() },
                    )
                    if (!s.on || note == null) Words(
                        if (s.on) pace(s) else if (s.server != null) "What you choose goes to your own server, ${s.server}, and nowhere else." else "What you choose goes to your own server, and nowhere else.",
                        Type.body, Modifier.padding(top = 6.dp), look.muted,
                    )
                }
                if (note != null) Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                    Column(Modifier.padding(20.dp)) {
                        Words(note.title, Type.head)
                        Words(note.text, Type.body, Modifier.padding(top = 4.dp), look.muted)
                        if (note.button != null) Act(note.button, Modifier.padding(top = 14.dp), if (ready && s.on) org.promptly.sync.browser.ui.Kind.PLAIN else MAIN, onClick = note.act)
                    }
                }
                if (note == null && s.on && !s.busy && s.fine > 0 && s.last.isEmpty()) NothingYet(s, d)
                else if (note == null && s.news) More(s, d)
                if (ready) {
                    val twentyFour = is24(androidx.compose.ui.platform.LocalContext.current)
                    Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                        Column(Modifier.padding(vertical = 4.dp)) {
                            for ((i, k) in s.offered.withIndex()) {
                                if (i > 0) HorizontalDivider(Modifier.padding(horizontal = 20.dp), color = look.line)
                                val on = k in s.kinds
                                val last = s.last[k]
                                val text = when {
                                    !s.on || !on -> null
                                    k.needs !in s.granted -> "Not allowed in Health Connect"
                                    last != null -> "${whenSaid(last.first, k.day != null, twentyFour)}, ${last.second}"
                                    s.fine > 0 -> "Nothing yet"
                                    else -> null
                                }
                                Flip(k.title, on, text = text, enabled = !(s.on && on && s.kinds.size == 1)) { d.flip(k, it) }
                            }
                        }
                    }
                    if (s.on) {
                        Part("More")
                        Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                            Column(Modifier.padding(vertical = 4.dp)) {
                                if (s.canBackground && !s.background) Line("Also while the app is closed", icon = Icons.History, text = "A few times a day, easy on the battery", onClick = d.background)
                                if (s.canHistory && !s.history) Line("Bring in older readings", icon = Icons.Download, text = "Everything from before the last 30 days", onClick = d.history)
                                Line("Read now", icon = Icons.Reload, enabled = !s.busy, onClick = d.now)
                                Line("What Android allows", icon = Icons.Shield, text = "Health Connect, App permissions", onClick = d.android)
                                Line("Privacy", icon = Icons.Lock, onClick = d.privacy)
                            }
                        }
                        Act("Stop", Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 20.dp), RISK) { stopping = true }
                    } else Line("Privacy", Modifier.padding(top = 8.dp), icon = Icons.Lock, onClick = d.privacy)
                }
            }
            AnimatedVisibility(ready && !s.on && !(s.refusals >= 2)) {
                Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 16.dp), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
                    Act(if (s.linking) "Linking this phone…" else "Connect", Modifier.fillMaxWidth(), MAIN, s.kinds.isNotEmpty() && !s.linking, d.connect)
                    Words("Android asks you next. Promptly only ever reads.", Type.small, color = look.muted)
                }
            }
        }
    }
    if (stopping) AlertDialog(
        onDismissRequest = { stopping = false }, containerColor = look.surface,
        title = { Words("Stop reading?", Type.title) },
        text = { Words("Nothing new comes to Health from this phone. What is already there stays. To delete that too, turn this phone or watch off in Health, Settings.", Type.body, color = look.muted) },
        confirmButton = { TextButton({ stopping = false; d.stop() }) { Words("Stop", Type.strong, color = look.danger) } },
        dismissButton = { TextButton({ stopping = false }) { Words("Cancel", Type.strong) } },
    )
}

/** Connected with an older app: there is more now, and Android has to ask for it. */
@Composable
private fun More(s: Seen, d: Does) = Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp)) {
    Column(Modifier.padding(20.dp)) {
        Words("More about your nights", Type.head)
        Words(if (s.canSkin) "Heart rate variability, breathing and skin temperature, if your watch measures them." else "Heart rate variability and breathing, if your watch measures them.", Type.body, Modifier.padding(top = 4.dp), look.muted)
        Row(Modifier.padding(top = 14.dp), Arrangement.spacedBy(10.dp)) {
            Act("Add them", kind = MAIN) { d.more(true) }
            Act("Not now") { d.more(false) }
        }
    }
}

/** Connected, and Health Connect is empty: usually the watch's own app doesn't share yet. */
@Composable
private fun NothingYet(s: Seen, d: Does) = Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp)) {
    Column(Modifier.padding(20.dp), Arrangement.spacedBy(8.dp)) {
        Words("Nothing from your watch yet", Type.head)
        Words("Your watch’s own app has to share with Health Connect first.", Type.body, color = look.muted)
        Words("With a Pixel Watch or Fitbit that is Google Health (called Fitbit before). In it, open Connections, then Partner apps, then “Sync your favorite health apps”, and set it up. The names can differ a little.", Type.body, color = look.muted)
        Words("With another watch, look for Health Connect in the settings of its app.", Type.body, color = look.muted)
        if (s.google != null) Act("Open ${s.google}", Modifier.padding(top = 6.dp), onClick = d.google)
    }
}
