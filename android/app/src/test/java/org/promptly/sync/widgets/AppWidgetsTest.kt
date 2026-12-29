package org.promptly.sync.widgets

import android.content.Context
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.testing.unit.hasContentDescription
import androidx.glance.testing.unit.hasText
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.time.LocalDate

/** Habits, Month, Dinner and Budget: what they work out, and that a habit's tap holds until it's sent. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppWidgetsTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val now = Samples.now()
    private val none = mutablePreferencesOf()

    @Before
    fun clean() = runBlocking {
        WidgetStore.wipe(ctx)
        HubStore.wipe(ctx)
    }

    private fun section() = JSONObject(
        """{"state": "ok", "file_id": "f", "day": "2026-12-29", "until": "2026-12-30T02:00:00+10:00", "habits": [
            {"id": "read", "name": "Read", "type": "yes_no", "target": 1, "value": 0, "done": false, "icon": "book-open", "said": "26 of the last 30 days"},
            {"id": "water", "name": "Water", "type": "count", "target": 2, "value": 1, "done": false},
            {"id": "run", "name": "Run", "type": "duration", "target": 30, "value": 0, "done": false}]}""",
    )

    @Test
    fun a_tap_shows_at_once_and_a_second_one_takes_it_back() = runBlocking {
        WidgetStore.tapHabit(ctx, "f", "read", "2026-12-29", true, "Read", now)
        assertTrue(HabitsLogic.rows(section(), WidgetStore.state.value.ops).first { it.id == "read" }.done)
        WidgetStore.tapHabit(ctx, "f", "read", "2026-12-29", false, "Read", now)
        assertTrue("nothing left to send", WidgetStore.state.value.ops.isEmpty())
    }

    @Test
    fun a_counted_one_goes_up_by_one_until_its_done() = runBlocking {
        val before = HabitsLogic.rows(section(), emptyList()).first { it.id == "water" }
        assertEquals(0.5, before.part, 0.01)
        assertTrue(before.taps)
        WidgetStore.tapHabit(ctx, "f", "water", "2026-12-29", null, "Water", now)
        val after = HabitsLogic.rows(section(), WidgetStore.state.value.ops).first { it.id == "water" }
        assertTrue(after.done && after.value == 2.0 && !after.taps)
        assertFalse("a timed one opens the app", HabitsLogic.rows(section(), emptyList()).first { it.id == "run" }.taps)
    }

    @Test
    fun one_ticked_just_now_stays_where_it_is() = runBlocking {
        val sec = section()
        WidgetStore.tapHabit(ctx, "f", "read", "2026-12-29", true, "Read", now)
        assertEquals(listOf("read", "water"), HabitsLogic.first(HabitsLogic.rows(sec, WidgetStore.state.value.ops), sec, 2).map { it.id })
        // Once it's saved, what's left to do has the room.
        HabitsLogic.patch(sec, JSONObject("""{"id": "read", "day": "2026-12-29", "value": 1, "done": true}"""))
        assertEquals(listOf("water", "run"), HabitsLogic.first(HabitsLogic.rows(sec, emptyList()), sec, 2).map { it.id })
        assertEquals("all fit: your own order", listOf("read", "water", "run"), HabitsLogic.first(HabitsLogic.rows(sec, emptyList()), sec, 3).map { it.id })
    }

    @Test
    fun a_tap_for_another_day_changes_nothing_here() = runBlocking {
        WidgetStore.tapHabit(ctx, "f", "read", "2026-12-28", true, "Read", now)
        assertFalse(HabitsLogic.rows(section(), WidgetStore.state.value.ops).first { it.id == "read" }.done)
    }

    @Test
    fun the_servers_answer_goes_into_the_saved_copy() = runBlocking {
        HubStore.save(ctx, JSONObject().put("habits", section()), now, null)
        WidgetStore.tapHabit(ctx, "f", "read", "2026-12-29", true, "Read", now)
        val op = WidgetStore.state.value.ops.single()
        WidgetStore.done(ctx, op, JSONObject("""{"habit": {"id": "read", "day": "2026-12-29", "value": 1, "done": true}}"""))
        assertTrue(WidgetStore.state.value.ops.isEmpty())
        assertTrue(HabitsLogic.rows(HubStore.state.value.section("habits")!!, emptyList()).first { it.id == "read" }.done)
    }

    @Test
    fun a_habit_that_is_gone_says_so_on_habits_only() = runBlocking {
        WidgetStore.tapHabit(ctx, "f", "read", "2026-12-29", true, "Read", now)
        WidgetStore.refused(ctx, WidgetStore.state.value.ops.single(), now)
        assertEquals("habits", WidgetStore.state.value.notices.single().area)
    }

    @Test
    fun yesterdays_ticks_are_not_todays() {
        val end = java.time.OffsetDateTime.parse("2026-12-30T02:00:00+10:00").toInstant().toEpochMilli()
        assertFalse(HabitsLogic.over(section(), end - 1))
        assertTrue(HabitsLogic.over(section(), end))
    }

    @Test
    fun the_months_weeks_start_on_the_phones_first_day() {
        val monday = MonthLogic.weeks(LocalDate.of(2026, 12, 29), DayOfWeek.MONDAY)
        assertEquals(LocalDate.of(2026, 11, 30), monday.first().first())
        assertEquals(LocalDate.of(2027, 1, 3), monday.last().last())
        val sunday = MonthLogic.weeks(LocalDate.of(2026, 2, 10), DayOfWeek.SUNDAY)
        assertEquals(LocalDate.of(2026, 2, 1), sunday.first().first())
        assertEquals(4, sunday.size)
    }

    @Test
    fun cents_go_where_theres_little_room() {
        assertEquals("$1,358", whole("$1,358.20"))
        assertEquals("¥1,358", whole("¥1,358"))
    }

    private fun shows(widget: HubWidget, hub: HubState, vararg texts: String, size: DpSize = DpSize(330.dp, 250.dp), said: String? = null) = runGlanceAppWidgetUnitTest {
        setContext(ctx)
        setAppWidgetSize(size)
        provideComposable { CompositionLocalProvider(LocalWidgetId provides 7) { widget.Body(hub, none, now) } }
        for (t in texts) onNode(hasText(t)).assertExists()
        if (said != null) onNode(hasContentDescription(said)).assertExists()
    }

    @Test fun habits_shows() = shows(HabitsWidget(), Samples.hub(), "Habits", "2 of 5", "Water", said = "Tick off Walk. 18 of the last 30 days")

    @Test fun habits_say_how_its_going_when_theres_room() = shows(HabitsWidget(), Samples.hub(), "Water", "26 of the\nlast 30 days", "3 of 5 days\n ", size = DpSize(330.dp, 190.dp))

    @Test
    fun a_small_one_keeps_the_circles_large() {
        assertEquals(0, HabitsLogic.lay(5, 300f, 84f, 18f, 13f).second)
        assertEquals(2, HabitsLogic.lay(5, 304f, 116f, 18f, 13f).second)
        assertEquals(1, HabitsLogic.lay(2, 300f, 130f, 18f, 13f).second)
        assertEquals("no said, from an older server", 0, HabitsLogic.lay(5, 420f, 210f, 18f, Float.MAX_VALUE).second)
    }

    @Test
    fun a_habit_has_its_line_picture() {
        val rows = HabitsLogic.rows(section(), emptyList())
        assertEquals(org.promptly.sync.R.drawable.wh_book_open, rows.first { it.id == "read" }.icon)
        assertEquals("26 of the last 30 days", rows.first { it.id == "read" }.said)
        assertEquals("one this phone doesn't know draws the emoji or a letter", null, rows.first { it.id == "water" }.icon)
        assertTrue(HabitPictures.all.size >= 54)
    }

    @Test fun habits_none() = shows(HabitsWidget(), HubState(JSONObject("""{"habits": {"state": "none"}}"""), now), "No habits yet")

    @Test fun dinner_shows() = shows(DinnerWidget(), Samples.hub(), "Tonight", "Chicken tacos", "Lentil soup", said = "Grocery list")

    @Test fun budget_shows() = shows(BudgetWidget(), Samples.hub(), "Free to spend", "$1,141", "Internet", "$79.00", said = "Add spending")

    @Test fun budget_says_when_it_was_never_set_up() = shows(BudgetWidget(), HubState(JSONObject("""{"budget": {"state": "ok", "ok": false, "needs": "pay", "left": null, "url": "/apps/budget/f"}}"""), now), "What's free to spend?")

    /** A server from before the one number, and a tile too small for more than it. */
    @Test fun budget_from_an_older_server() = shows(BudgetWidget(), HubState(JSONObject("""{"budget": {"state": "ok", "left": "$841.80", "label": "December", "url": "/apps/budget/f"}}"""), now), "$841", "Free to spend")

    @Test fun budget_small() = shows(BudgetWidget(), Samples.hub(), "$1,141", size = DpSize(80.dp, 80.dp))

    @Test fun budget_over() {
        val hub = Samples.hub()
        hub.section("budget")!!.put("over", true).put("free", "$20").put("left", "-$20")
        shows(BudgetWidget(), hub, "$20", "Over by")
    }

    @Test fun month_lists_whats_coming_when_wide() = shows(MonthWidget(), Samples.hub(), "Coming up", "Swimming", size = DpSize(600.dp, 250.dp))
}
