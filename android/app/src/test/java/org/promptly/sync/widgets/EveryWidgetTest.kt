package org.promptly.sync.widgets

import android.content.Context
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.test.core.app.ApplicationProvider
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.ZoneId

/** Every widget draws at every size, from one place to a tablet's full width, at normal and
 *  large text, full, empty and before the first sync, without falling over. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EveryWidgetTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val clock = Clock(ZoneId.of("Australia/Sydney"), true, java.util.Locale.UK)
    private val now = Samples.now()
    private val sizes = listOf(50, 72, 96, 110, 130, 160, 220, 330, 600).flatMap { w -> listOf(50, 72, 96, 110, 160, 220, 330, 700).map { h -> DpSize(w.dp, h.dp) } }

    private fun draws(scale: Float, body: @Composable (DpSize) -> Unit) {
        val c = ctx.createConfigurationContext(android.content.res.Configuration(ctx.resources.configuration).apply { fontScale = scale })
        for (size in sizes) runCatching {
            runGlanceAppWidgetUnitTest {
                setContext(c)
                setAppWidgetSize(size)
                provideComposable { CompositionLocalProvider(LocalWidgetId provides 7) { body(size) } }
                awaitIdle()
            }
        }.onFailure { throw AssertionError("at $size, text $scale: ${it.message}", it) }
    }

    private fun all(body: @Composable (DpSize) -> Unit) = listOf(1f, 1.5f, 2f).forEach { draws(it, body) }

    private val empty = HubState(fetchedAt = now)
    private val hubs = listOf(Samples.hub(), empty, HubState())
    private val nothing: Preferences = mutablePreferencesOf()

    @Test fun hub_widgets() {
        for (kind in Widgets.ALL) {
            val w = kind.widget() as? HubWidget ?: continue
            for (hub in hubs) all { w.Body(hub, nothing, now) }
        }
    }

    private val states = listOf(WidgetState(Snapshot(0, null, null, null, null), loaded = true))

    @Test fun agenda() = (states + Samples.calendarAndTasks()).forEach { s -> all { AgendaContent(s, AgendaConfig(), now, clock, it.width < AgendaWidget.WIDE.width, it) } }

    @Test fun tasks() = (states + Samples.calendarAndTasks()).forEach { s -> all { TasksContent(s, TasksConfig(), now, clock, it.width < TasksWidget.WIDE.width, it) } }

    @Test fun notes() = (states + Samples.notes()).forEach { s -> all { NotesContent(s, NotesConfig(), now, clock, it) } }

    @Test fun one_note() = (states + Samples.notes()).forEach { s -> all { OneNoteContent(s, Samples.LIST_ID, "Shopping", now, clock, 7, it) } }
}
