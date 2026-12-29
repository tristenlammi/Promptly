package org.promptly.sync.widgets

import android.appwidget.AppWidgetManager
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.widget.TextClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch
import org.promptly.sync.R
import org.promptly.sync.capture.CaptureTheme
import java.time.ZoneId

/** The Clock widget: its face, and the places on the World one. */
class ClockConfigActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val id = widgetId(this)
        if (id == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()
        ready(this, id)
        setContent {
            CaptureTheme {
                val scope = rememberCoroutineScope()
                var face by remember { mutableStateOf(ClockFace.DIAL) }
                var cities by remember { mutableStateOf(Cities.of(null, ZoneId.systemDefault())) }
                var q by remember { mutableStateOf("") }
                LaunchedEffect(Unit) {
                    prefsOf(this@ClockConfigActivity, id)?.let {
                        face = ClockFace.of(it[ClockWidget.FACE])
                        cities = Cities.of(it[ClockWidget.CITIES], ZoneId.systemDefault())
                    }
                }
                fun keep() = scope.launch {
                    save(this@ClockConfigActivity, id, { p ->
                        p[ClockWidget.FACE] = face.key
                        p[ClockWidget.CITIES] = cities.joinToString(",") { it.zone }
                    }) { ClockWidget().update(this@ClockConfigActivity, it) }
                }
                Screen("Clock", look = id, own = if (face == ClockFace.DIGITS) "Terracotta" else null, onSave = {
                    scope.launch {
                        keep().join()
                        finish()
                    }
                }) {
                    Section("Face")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        for (f in ClockFace.entries) FacePicture(f, f == face) { face = f; keep() }
                    }
                    Text(face.about, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
                    if (face == ClockFace.WORLD) {
                        Section("Places")
                        for (c in cities) Tick(c.name, true, { if (cities.size > 1) cities = cities - c })
                        if (cities.size < Cities.MAX) {
                            OutlinedTextField(q, { q = it }, Modifier.fillMaxWidth().padding(top = 8.dp), label = { Text("Add a place") }, placeholder = { Text("London, Auckland…") }, singleLine = true)
                            if (q.isNotBlank()) for (c in Cities.search(q).filter { it !in cities }.take(8)) Tick(c.name, false, { cities = cities + c; q = "" })
                        } else Text("Take one off to add another.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }

    /** A face as it looks, running. */
    @Composable
    private fun FacePicture(f: ClockFace, chosen: Boolean, onPick: () -> Unit) {
        Column(Modifier.selectable(chosen, onClick = onPick, role = Role.RadioButton), horizontalAlignment = Alignment.CenterHorizontally) {
            val edge = if (chosen) Modifier.border(2.dp, MaterialTheme.colorScheme.onSurfaceVariant, RoundedCornerShape(20.dp)) else Modifier
            Box(edge.size(76.dp).clip(RoundedCornerShape(20.dp)).background(MaterialTheme.colorScheme.surfaceContainerHighest).padding(8.dp), contentAlignment = Alignment.Center) {
                when (f) {
                    ClockFace.DIAL -> Drawn(R.layout.wc_face_plain)
                    ClockFace.ORBIT -> Drawn(R.layout.wc_face_orbit) { it.findViewById<TextClock>(R.id.wc_text).run { setTextSize(android.util.TypedValue.COMPLEX_UNIT_DIP, 10f); format12Hour = "h:mm" } }
                    ClockFace.DIGITS -> Text("10\n42", style = MaterialTheme.typography.headlineSmall)
                    ClockFace.WORLD -> Column {
                        for (z in cities()) Row(Modifier.fillMaxWidth()) { Text(z.name, style = MaterialTheme.typography.labelSmall, maxLines = 1) }
                    }
                }
            }
            Text(f.label, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(top = 4.dp))
        }
    }

    private fun cities() = listOf("Europe/London", "Asia/Tokyo", "America/New_York").map { City(it, Cities.name(it)) }

    @Composable
    private fun Drawn(layout: Int, more: (View) -> Unit = {}) =
        AndroidView({ LayoutInflater.from(it).inflate(layout, null).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS; more(this) } }, Modifier.size(60.dp))
}

/** The Timers widget: which lengths it offers. */
class TimersConfigActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val id = widgetId(this)
        if (id == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()
        ready(this, id)
        setContent {
            CaptureTheme {
                val scope = rememberCoroutineScope()
                var picked by remember { mutableStateOf(ClockWords.PRESETS) }
                LaunchedEffect(Unit) { prefsOf(this@TimersConfigActivity, id)?.let { picked = ClockWords.presets(it[TimersWidget.PRESETS]) } }
                Screen("Timers", look = id, onSave = {
                    scope.launch {
                        save(this@TimersConfigActivity, id, { p -> p[TimersWidget.PRESETS] = picked.joinToString(",") }) { TimersWidget().update(this@TimersConfigActivity, it) }
                        finish()
                    }
                }) {
                    Section("One-tap timers")
                    Text("Up to ${ClockWords.MAX_PRESETS}. The widget shows as many as fit.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (m in ClockWords.CHOICES) {
                            val on = m in picked
                            FilterChip(on, {
                                if (on && picked.size > 1) picked = picked - m else if (!on && picked.size < ClockWords.MAX_PRESETS) picked = (picked + m).sorted()
                            }, { Text(ClockWords.preset(m).let { (n, u) -> "$n $u" }) })
                        }
                    }
                }
            }
        }
    }
}
