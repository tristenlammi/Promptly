package org.promptly.sync.widgets

import android.content.Context
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.testing.unit.hasContentDescription
import androidx.glance.testing.unit.hasText
import androidx.test.core.app.ApplicationProvider
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.clock.ClockAlarm
import org.promptly.sync.clock.ClockState
import org.promptly.sync.clock.ClockTimer
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Locale

/** The Clock, Timers, Alarms and Weather widgets: what they say, and that they draw at every size. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ClockWidgetsTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val zone = ZoneId.systemDefault()
    private val now = LocalDateTime.of(2026, 12, 29, 15, 20).atZone(zone).toInstant().toEpochMilli() // a Tuesday
    private val clock = Clock(zone, false, Locale.UK)

    // ------------------------------------------------------------ words

    @Test
    fun `presets read as people say them, and a broken setting falls back`() {
        assertEquals("5" to "min", ClockWords.preset(5))
        assertEquals("1" to "hour", ClockWords.preset(60))
        assertEquals("1½" to "hours", ClockWords.preset(90))
        assertEquals("1 minute", ClockWords.presetSaid(1))
        assertEquals(listOf(5, 20), ClockWords.presets("20, 5,5,0,99999,x"))
        assertEquals(ClockWords.PRESETS, ClockWords.presets(""))
        assertEquals(ClockWords.PRESETS, ClockWords.presets(null))
    }

    @Test
    fun `what's left rounds up and keeps its room`() {
        assertEquals("4:05", ClockWords.left(244_100))
        assertEquals("1:02:09", ClockWords.left(3_729_000))
        assertTrue(ClockWords.ems(3_600_000) > ClockWords.ems(3_599_000))
    }

    @Test
    fun `ringing first, then the soonest, paused last`() {
        val t = listOf(
            ClockTimer("paused", "", 60_000, 0, leftMs = 1_000),
            ClockTimer("late", "", 60_000, now + 90_000),
            ClockTimer("soon", "", 60_000, now + 30_000),
            ClockTimer("rings", "", 60_000, now, ringing = true),
        )
        assertEquals(listOf("rings", "soon", "late", "paused"), ClockWords.order(t).map { it.id })
        // Only the ones there's room for, and those stay in the order they were started.
        val kept = ClockWords.steady(t, 2).map { it.id }
        assertEquals(t.map { it.id }.filter { it == "rings" || it == "soon" }, kept)
        assertEquals(listOf(now + 90_000, now + 30_000), ClockWords.moments(ClockState(timers = t), now))
    }

    @Test
    fun `somebody else's and the hidden ones`() {
        val mine = ClockTimer("1", "Eggs", 60_000, 5_000)
        val theirs = ClockTimer("2", "Dinner", 60_000, 9_000, owner = "Sam")
        val tablet = ClockTimer("3", "Rice", 60_000, 1_000, device = "tablet")
        // Hidden, or over on the device it rings on: not on the widget, and nothing to wake for.
        assertEquals(listOf("1", "2"), ClockWords.shown(listOf(mine, theirs, theirs.copy(id = "4", hidden = true), tablet), 2_000).map { it.id })
        assertEquals(listOf("1", "2", "3"), ClockWords.shown(listOf(mine, theirs, tablet), 500).map { it.id })
        assertEquals(listOf(5_000L, 9_000L), ClockWords.moments(ClockState(timers = listOf(mine, theirs, tablet)), 2_000))
    }

    @Test
    fun `days, and the small am`() {
        assertEquals("Weekdays", ClockWords.days(DayOfWeek.entries.toSet() - setOf(DayOfWeek.SATURDAY, DayOfWeek.SUNDAY), Locale.UK))
        assertEquals("Mon, Wed", ClockWords.days(setOf(DayOfWeek.WEDNESDAY, DayOfWeek.MONDAY), Locale.UK))
        assertEquals("", ClockWords.days(emptySet()))
        assertEquals("6:30" to "am", ClockWords.split("6:30 am"))
        assertEquals("6:30" to "am", ClockWords.split("6:30\u202fam"))
        assertEquals("06:30" to "", ClockWords.split("06:30"))
    }

    @Test
    fun `the list of alarms leaves out the one shown large`() {
        val rows = ClockWords.rows(ClockState(alarms = listOf(ClockAlarm("off", "Bins", 19, 0, setOf(DayOfWeek.TUESDAY), on = false), ClockAlarm("a", "", 6, 30), ClockAlarm("b", "Gym", 7, 0))), now, clock, without = "a")
        assertEquals(listOf("b", "off"), rows.map { it.id })
        assertEquals("Gym · Tomorrow", rows[0].about)
        assertEquals("Bins · Tue", rows[1].about)
        assertFalse(rows[1].on)
    }

    @Test
    fun `places are real ones, six at most, and found by name`() {
        val home = ZoneId.of("Australia/Brisbane")
        assertEquals("New York", Cities.name("America/New_York"))
        assertEquals(listOf("Europe/London"), Cities.of("Europe/London,Nowhere/Atall,Europe/London", home).map { it.zone })
        assertTrue(Cities.of(null, home).size in 1..Cities.MAX)
        assertTrue(Cities.search("lond").any { it.zone == "Europe/London" })
    }

    // ------------------------------------------------------------ weather

    /** Seven days from the 29th at +10: 20° and clear, with rain likely from [wet]. */
    private fun forecast(wet: IntRange = 18..20, code: Int = 61): Forecast {
        val hours = 7 * 24
        fun arr(f: (Int) -> Any) = org.json.JSONArray((0 until hours).map(f))
        return Forecast.parse(
            JSONObject().put("state", "ok").put("at", "2026-12-29T05:00:00+00:00").put("offset", 36_000)
                .put("hours", JSONObject().put("from", "2026-12-29T00:00").put("temp", arr { 20.4 + it % 24 }).put("code", arr { if (it in wet) code else 0 }).put("rain", arr { if (it in wet) 80 else 0 }))
                .put("days", org.json.JSONArray((0 until 7).map { JSONObject().put("date", java.time.LocalDate.of(2026, 12, 29).plusDays(it.toLong()).toString()).put("code", 0).put("high", 30.6).put("low", 19.5).put("rise", "2026-12-29T04:53").put("set", "2026-12-29T18:46") })),
        )!!
    }

    private fun brisbane(h: Int, m: Int = 0, day: Int = 29) = LocalDateTime.of(2026, 12, day, h, m).toInstant(ZoneOffset.ofHours(10)).toEpochMilli()

    @Test
    fun `the hour and the day stay right without a new answer`() {
        val f = forecast()
        assertEquals(35, f.current(brisbane(15, 20))!!.temp)
        assertEquals(23, f.current(brisbane(3, 0, day = 31))!!.temp)
        assertEquals(7, f.days(brisbane(15)).size)
        assertEquals(5, f.days(brisbane(15, 0, day = 31)).size)
        assertEquals(31, f.days(brisbane(15)).first().high)
        // Past its end: nothing, rather than an old hour.
        assertNull(f.current(brisbane(15) + 8 * 86_400_000L))
        assertNull(f.current(brisbane(23, 0, day = 28)))
    }

    @Test
    fun `it says when the rain comes and when it stops`() {
        val f = forecast()
        val h = { t: LocalDateTime -> "${t.hour}" }
        assertEquals("Rain likely from 18", f.ahead(brisbane(15), h))
        assertEquals("Dry again by 21", f.ahead(brisbane(19), h))
        assertNull(f.ahead(brisbane(21), h))
        assertEquals("Storms likely from 18", forecast(code = 95).ahead(brisbane(15), h))
        assertEquals("Snow likely from 18", forecast(code = 73).ahead(brisbane(15), h))
        assertEquals("Wet for hours yet", forecast(wet = 0..100).ahead(brisbane(15), h))
    }

    @Test
    fun `night goes by the sun`() {
        val f = forecast()
        assertFalse(f.current(brisbane(18, 10))!!.night)
        assertTrue(f.current(brisbane(19, 10))!!.night)
        assertTrue(f.dusk(brisbane(18, 30)))
        assertFalse(f.dusk(brisbane(12)))
    }

    @Test
    fun `something else than a forecast isn't one`() {
        assertNull(Forecast.parse(null))
        assertNull(Forecast.parse(JSONObject("""{"state":"no_home"}""")))
        assertNull(Forecast.parse(JSONObject("""{"state":"ok","hours":{"from":"x"}}""")))
        assertNotNull(Forecast.parse(Samples.weather()))
        for (code in 0..99) Sky.of(code)
        assertEquals(Sky.RAIN, Sky.of(81))
    }

    @Test
    fun `the widgets wake at the next full hour`() {
        val at = Boundaries.nextHour(now, zone)
        assertEquals(LocalDateTime.of(2026, 12, 29, 16, 0).atZone(zone).toInstant().toEpochMilli(), at)
    }

    // ------------------------------------------------------------ drawing

    @Test
    fun timers_offer_a_start_when_none_run() = runGlanceAppWidgetUnitTest {
        setContext(ctx)
        setAppWidgetSize(DpSize(320.dp, 72.dp))
        provideComposable { TimersWidget().Face(ClockState(), emptyPreferences(), now) }
        onNode(hasContentDescription("Start 5 minutes")).assertExists()
    }

    @Test
    fun timers_show_who_rings_and_their_buttons() = runGlanceAppWidgetUnitTest {
        setContext(ctx)
        setAppWidgetSize(DpSize(320.dp, 180.dp))
        val s = Samples.clock(now)
        provideComposable { TimersWidget().Face(s.copy(timers = listOf(s.timers[0].copy(ringing = true), s.timers[1])), emptyPreferences(), now) }
        onNode(hasText("Time's up")).assertExists()
        onNode(hasContentDescription("Stop Pasta")).assertExists()
        onNode(hasContentDescription("Pause Laundry")).assertExists()
    }

    @Test
    fun alarms_show_the_next_large_and_turn_the_others_on() = runGlanceAppWidgetUnitTest {
        setContext(ctx)
        setAppWidgetSize(DpSize(320.dp, 300.dp))
        provideComposable { AlarmsWidget().Face(Samples.clock(now), emptyPreferences(), now) }
        onNode(hasText("Tomorrow")).assertExists()
        onNode(hasText("Bins out · Tue")).assertExists()
        onNode(hasContentDescription("Alarm at ${clockOf(ctx).time(java.time.LocalTime.of(19, 0))} is off. Tap to turn it on")).assertExists()
    }

    @Test
    fun weather_says_why_there_is_none() {
        for ((json, words) in listOf("""{"weather":{"state":"no_home"}}""" to "Where's Home?", """{"weather":{"state":"off"}}""" to "The weather is off", "{}" to "No forecast just now")) runGlanceAppWidgetUnitTest {
            setContext(ctx)
            setAppWidgetSize(DpSize(200.dp, 160.dp))
            provideComposable { WeatherWidget().Body(HubState(JSONObject(json), now, null, 1), emptyPreferences(), now) }
            onNode(hasText(words)).assertExists()
        }
    }

    @Test
    fun an_old_forecast_says_how_old() = runGlanceAppWidgetUnitTest {
        setContext(ctx)
        setAppWidgetSize(DpSize(320.dp, 320.dp))
        val t = System.currentTimeMillis()
        val h = HubState(JSONObject().put("weather", Samples.weather(fetchedAt = t - 5 * 3_600_000)), t, null, 1)
        provideComposable { WeatherWidget().Body(h, emptyPreferences(), t) }
        onNode(hasText("Forecast from")).assertExists()
    }

    @Test
    fun every_size_draws() {
        val s = Samples.clock(now)
        val busy = ClockState((0..8).map { s.timers[it % 2].copy(id = "$it", endsAt = now + it * 5_000_000L + 1000) }, (0..9).map { s.alarms[it % 3].copy(id = "$it") })
        val t = System.currentTimeMillis()
        for (scale in listOf(1f, 1.6f, 2f)) {
            val c = ctx.createConfigurationContext(android.content.res.Configuration(ctx.resources.configuration).apply { fontScale = scale })
            for (w in listOf(50, 72, 110, 160, 230, 330, 600)) for (h in listOf(50, 72, 110, 160, 250, 400, 700)) {
                val size = DpSize(w.dp, h.dp)
                fun draw(what: @androidx.compose.runtime.Composable () -> Unit) = runGlanceAppWidgetUnitTest { setContext(c); setAppWidgetSize(size); provideComposable(what) }
                for (f in ClockFace.entries) draw { ClockWidget().Face(s, mutablePreferencesOf(ClockWidget.FACE to f.key), now) }
                for (st in listOf(ClockState(), s, busy)) {
                    draw { TimersWidget().Face(st, emptyPreferences(), now) }
                    draw { AlarmsWidget().Face(st, emptyPreferences(), now) }
                }
                draw { WeatherWidget().Body(Samples.hub(), emptyPreferences(), t) }
                draw { WeatherWidget().Body(HubState(), emptyPreferences(), t) }
            }
        }
    }
}
