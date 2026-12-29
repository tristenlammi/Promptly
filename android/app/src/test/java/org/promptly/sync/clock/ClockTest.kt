package org.promptly.sync.clock

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ClockTest {
    private val ctx get() = RuntimeEnvironment.getApplication()
    private val zone = ZoneId.of("Australia/Brisbane")
    private fun at(day: Int, h: Int, m: Int = 0) = LocalDateTime.of(2026, 12, day, h, m).atZone(zone).toInstant().toEpochMilli()

    @Test
    fun a_timer_pauses_goes_on_and_gets_more_time() {
        val t = Clock.startTimer(ctx, 600_000, "pasta", now = 1_000)
        fun it() = Clock.state.value.timers.single { x -> x.id == t.id }
        Clock.pause(ctx, t.id, now = 101_000)
        assertEquals(500_000L, it().left(9_999_999))
        Clock.resume(ctx, t.id, now = 200_000)
        assertEquals(700_000L, it().endsAt)
        Clock.add(ctx, t.id, 300_000, now = 200_000)
        assertEquals(800_000L, it().left(200_000))
        Clock.cancelTimer(ctx, t.id)
        assertTrue(Clock.state.value.timers.none { x -> x.id == t.id })
    }

    @Test
    fun an_alarm_knows_when_it_rings_next() {
        val once = ClockAlarm("a", "", 6, 30)
        assertEquals(at(30, 6, 30), once.next(at(29, 21), zone)) // 29 December 2026 is a Tuesday
        val week = once.copy(days = setOf(DayOfWeek.MONDAY, DayOfWeek.WEDNESDAY))
        assertEquals(at(30, 6, 30), week.next(at(29, 21), zone))
        assertEquals(LocalDateTime.of(2027, 1, 4, 6, 30).atZone(zone).toInstant().toEpochMilli(), week.copy(skip = LocalDate.of(2026, 12, 30)).next(at(29, 21), zone))
        assertEquals(at(29, 21, 9), once.copy(snoozedTo = at(29, 21, 9)).next(at(29, 21), zone))
        assertNull(once.copy(on = false).next(at(29, 21), zone))
    }

    @Test
    fun it_reads_back_what_it_wrote() {
        val s = ClockState(
            listOf(ClockTimer("t", "pasta", 60_000, 5, 40_000)),
            listOf(ClockAlarm("a", "gym", 6, 5, setOf(DayOfWeek.FRIDAY), skip = LocalDate.of(2026, 12, 30), snoozedTo = 9)), 3,
        )
        assertEquals(s, Clock.parse(Clock.json(s)))
    }
}
