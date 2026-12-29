package org.promptly.sync.clock

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.promptly.sync.browser.ui.BottomSheet
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look

// What a timer or an alarm has to do with your other devices, your people and your home.

/** "Dinner in 20", for everyone at home. Nothing here until you're in a group. */
@Composable
internal fun ShareWith(t: ClockTimer) {
    val context = LocalContext.current
    val groups by ClockSync.groups.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf(false) }
    if (groups.isEmpty() && t.group.isEmpty()) return
    Choice("Who sees it", t.groupName.ifEmpty { "Only you" }) { open = true }
    if (open) PickSheet("Who sees it", "They see its name and the time left, on their own devices. Only you can stop it.", listOf(ClockSync.Pick("", "Only you")) + groups, t.group, {
        Clock.share(context, t.id, it.id.ifEmpty { null }, it.name)
    }) { open = false }
}

/** Which phone it rings on, and what it starts at home. */
@Composable
internal fun Elsewhere(a: ClockAlarm, change: (ClockAlarm) -> Unit) {
    val context = LocalContext.current
    if (!a.ringsHere) Choice("Rings on ${a.deviceName.ifEmpty { "another phone" }}", "Ring here instead") { change(a.copy(device = "", deviceName = "")) }
    val routines by ClockSync.routines.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { ClockSync.findRoutines(context) }
    var open by remember { mutableStateOf(false) }
    if (routines.isEmpty() && a.routine.isEmpty()) return
    Choice("Start at home", a.routineName.ifEmpty { "Nothing" }) { open = true }
    if (open) PickSheet("Start at home", "It starts when the alarm rings. One that has to do with a door, a lock or a garage isn’t here: an alarm never starts those.", listOf(ClockSync.Pick("", "Nothing")) + routines, a.routine, {
        change(a.copy(routine = it.id, routineName = if (it.id.isEmpty()) "" else it.name))
    }) { open = false }
}

@Composable
private fun PickSheet(title: String, about: String, all: List<ClockSync.Pick>, chosen: String, onPick: (ClockSync.Pick) -> Unit, onClose: () -> Unit) = BottomSheet(onClose) {
    Column(Modifier.padding(horizontal = 12.dp)) { // (the sheet scrolls)
        Head(title, Modifier.padding(start = 12.dp))
        for (p in all) Row(
            Modifier.fillMaxWidth().selectable(p.id == chosen, role = Role.RadioButton) {
                onPick(p)
                onClose()
            }.heightIn(min = 52.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Words(p.name, if (p.id == chosen) Type.strong else Type.body, Modifier.weight(1f), lines = 1)
            if (p.id == chosen) Icon(Icons.Check, null, Modifier.size(20.dp), tint = look.text)
        }
        Words(about, Type.body, Modifier.padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 12.dp), look.muted)
    }
}
