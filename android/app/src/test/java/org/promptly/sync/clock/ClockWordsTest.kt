package org.promptly.sync.clock

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.Locale

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ClockWordsTest {
    /** The same cases as the web page's (`words.test.ts`). */
    @Test
    fun what_was_typed() {
        val cases = JSONArray(File(System.getProperty("pw.frontend"), "src/clock/words.cases.json").readText())
        val wrong = (0 until cases.length()).map(cases::getJSONObject).mapNotNull { c ->
            val want: Typed? = c.optJSONObject("timer")?.let { Typed.Timer(it.getLong("ms"), it.getString("name")) } ?: c.optJSONObject("alarm")?.let { a: JSONObject ->
                val days = a.getJSONArray("days")
                Typed.Alarm(a.getInt("hour"), a.getInt("minute"), (0 until days.length()).map { DayOfWeek.of(days.getInt(it)) }.toSet(), a.getString("name"), a.getBoolean("tomorrow"))
            }
            val got = ClockWords.read(c.getString("typed"), c.optBoolean("h24"))
            if (got == want) null else "\"${c.getString("typed")}\": $got, not $want"
        }
        assertEquals(emptyList<String>(), wrong)
    }

    private val zone = ZoneId.of("Europe/London")
    private fun at(y: Int, mo: Int, d: Int, h: Int, m: Int = 0, s: Int = 0) = LocalDateTime.of(y, mo, d, h, m, s).atZone(zone).toInstant().toEpochMilli()

    @Test
    fun how_far_ahead() {
        val now = at(2026, 12, 29, 16, 45)
        assertEquals("in 13 h 45 min", ClockWords.ahead(at(2026, 12, 30, 6, 30), now, zone, Locale.UK))
        assertEquals("in 1 min", ClockWords.ahead(now + 20_000, now, zone, Locale.UK))
        assertEquals("tomorrow", ClockWords.ahead(at(2026, 12, 30, 16, 45), now, zone, Locale.UK))
        assertEquals("on Saturday", ClockWords.ahead(at(2027, 1, 2, 7), now, zone, Locale.UK))
        assertEquals("1 h 20 min", ClockWords.short(4_800_000))
        assertEquals("1:05.3", ClockWords.tenths(65_300))
        assertEquals("1:00:00.0", ClockWords.tenths(3_600_000))
    }

    @Test
    fun an_arc_ends_where_the_minute_hand_will_be() {
        val now = at(2026, 12, 29, 16, 45, 30)
        for (left in listOf(60_000L, 512_000L, 1_987_000L, 3_599_000L, 4_500_000L, 9_000_000L)) {
            val arc = Dial.arc(left)
            val end = (Dial.hands(now, zone).minute + arc.sweep) % 360f
            assertEquals(Dial.hands(now + left, zone).minute, end, 0.05f)
            assertEquals((left / 3_600_000).toInt(), arc.hours)
        }
    }

    @Test
    fun winding_past_an_hour_and_back_to_nothing() {
        val w = Dial.Winding(270f, 330f)
        assertEquals(10, w.minutes)
        for (a in listOf(30f, 120f, 210f, 268f)) w.to(a)
        assertEquals(60, w.minutes)
        w.to(330f)
        assertEquals(70, w.minutes)
        for (a in listOf(270f, 180f, 90f, 0f, 280f, 250f, 200f)) w.to(a)
        assertEquals(0, w.minutes)
        w.to(212f)
        assertEquals(2, w.minutes)
        assertEquals(0, Dial.Winding(90f, 85f).minutes)
        assertEquals(90f to 90f, Dial.polar(270f, 180f, 360f))
    }

    @Test
    fun an_alarm_on_the_nights_the_clocks_change() {
        val a = ClockAlarm("a", "", 1, 30, setOf(DayOfWeek.SUNDAY))
        // 28 March 2027: there is no half past one; it rings at half past two.
        assertEquals(at(2027, 3, 28, 2, 30), a.next(at(2027, 3, 27, 12), zone))
        // 31 October 2027 has it twice: once is enough.
        val first = a.next(at(2027, 10, 30, 12), zone)!!
        assertEquals(LocalDate.of(2027, 11, 7), java.time.Instant.ofEpochMilli(a.next(first, zone)!!).atZone(zone).toLocalDate())
        assertTrue(a.copy(hour = 0, minute = 0).next(at(2026, 12, 26, 23, 59), zone)!! == at(2026, 12, 27, 0))
    }

    @Test fun scrollingByTheEdgeWindsNothing() {
        // The hand at 5 to; a thumb on the right side going up or down is scrolling.
        assertEquals(false, Dial.winds(90f, 330f, 2f, -40f))
        assertEquals(false, Dial.winds(250f, 330f, 5f, 40f))
        // From the handle any way counts, also across twelve, and sideways along the top.
        assertEquals(true, Dial.winds(345f, 330f, 0f, 40f))
        assertEquals(true, Dial.winds(5f, 350f, 0f, 40f))
        assertEquals(true, Dial.winds(60f, 330f, 40f, 5f))
    }
}
