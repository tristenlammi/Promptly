package org.promptly.sync.clock

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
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

    private val lateA = mutableListOf<ClockAlarm>()
    private val lateT = mutableListOf<ClockTimer>()
    private fun settle(s: ClockState, now: Long) = Clock.settle(s, now, lateA, lateT)

    @Test
    fun what_is_due_rings_and_what_is_long_past_was_missed() {
        val s = ClockState(
            listOf(ClockTimer("due", "", 60_000, at(29, 7)), ClockTimer("old", "", 60_000, at(29, 5)), ClockTimer("paused", "", 60_000, 0, 5_000), ClockTimer("later", "", 60_000, at(29, 8))),
            listOf(
                ClockAlarm("once", "", 6, 55, at = at(29, 6, 55)),
                ClockAlarm("missed", "", 5, 0, at = at(29, 5)),
                ClockAlarm("missed-weekly", "", 5, 0, setOf(DayOfWeek.TUESDAY), at = at(29, 5)),
                ClockAlarm("off", "", 6, 59, on = false, at = at(29, 6, 59)),
                ClockAlarm("snoozed", "", 6, 0, snoozedTo = at(29, 7), at = at(29, 7)),
            ),
        )
        val got = settle(s, at(29, 7, 1))
        assertEquals(listOf("due"), got.timers.filter { it.ringing }.map { it.id })
        assertEquals(listOf("due", "paused", "later"), got.timers.map { it.id })
        assertEquals(listOf("once", "snoozed"), got.alarms.filter { it.ringing }.map { it.id })
        assertEquals(listOf("missed", "missed-weekly"), lateA.map { it.id })
        assertEquals(listOf("old"), lateT.map { it.id })
        assertEquals(false, got.alarms.single { it.id == "missed" }.on)
        assertEquals(true, got.alarms.single { it.id == "missed-weekly" }.on)
    }

    @Test
    fun stopping_snoozing_and_a_change_by_somebody_else() {
        Clock.save(ctx, ClockAlarm("once", "", 6, 30, ringing = true))
        Clock.save(ctx, ClockAlarm("week", "", 6, 30, setOf(DayOfWeek.MONDAY), ringing = true))
        fun it(id: String) = Clock.state.value.alarms.single { x -> x.id == id }
        Clock.snooze(ctx, "once")
        assertTrue(!it("once").ringing && it("once").on)
        assertTrue(it("once").at!! in System.currentTimeMillis() + 9 * 60_000..System.currentTimeMillis() + 11 * 60_000)
        Clock.stopAlarm(ctx, "once")
        assertEquals(false, it("once").on)
        assertNull(it("once").at)
        Clock.stopAlarm(ctx, "week")
        assertTrue(it("week").on && it("week").at != null)
    }

    @Test
    fun the_wake_ups_follow_what_is_set() {
        Ringer.init(ctx)
        val alarms = shadowOf(ctx.getSystemService(android.app.AlarmManager::class.java))
        Clock.state.value.let { s -> s.timers.forEach { Clock.cancelTimer(ctx, it.id) }; s.alarms.forEach { Clock.delete(ctx, it.id) } }
        assertEquals(0, alarms.scheduledAlarms.size)
        val t = Clock.startTimer(ctx, 600_000)
        Clock.save(ctx, ClockAlarm("a", "", 6, 30))
        assertEquals(2, alarms.scheduledAlarms.size)
        assertEquals(1, alarms.scheduledAlarms.count { it.alarmClockInfo != null })
        Clock.pause(ctx, t.id)
        Clock.turn(ctx, "a", false)
        assertEquals(0, alarms.scheduledAlarms.size)
    }

    @Test
    fun what_a_conversation_is_told() {
        val s = ClockState(listOf(ClockTimer("t", "pasta", 60_000, at(29, 21) + 30_000)), listOf(ClockAlarm("a", "gym", 6, 5, setOf(DayOfWeek.WEDNESDAY))))
        val j = org.promptly.sync.talk.PhoneClock.json(s, at(29, 21), zone)
        assertEquals(30.0, j.getJSONArray("timers").getJSONObject(0).getDouble("left_s"), 0.01)
        assertEquals("2026-12-30T06:05", j.getJSONArray("alarms").getJSONObject(0).getString("next"))
    }

    @Test
    fun what_rang_when_the_app_was_ended_does_not_ring_for_ever() {
        lateA.clear(); lateT.clear()
        val now = at(30, 9)
        val ringing = ClockState(
            listOf(ClockTimer("new", "", 60_000, now - 60_000, ringing = true), ClockTimer("old", "eggs", 60_000, now - 3_600_000, ringing = true)),
            listOf(ClockAlarm("a", "", 7, 0, setOf(DayOfWeek.WEDNESDAY), ringing = true, at = now - 7_200_000)),
        )
        val s = Clock.settle(ringing, now, lateA, lateT)
        assertEquals(listOf("new"), s.timers.map { it.id })
        assertEquals(listOf("old"), lateT.map { it.id })
        assertEquals(listOf("a"), lateA.map { it.id })
        assertTrue(s.alarms.single().on && !s.alarms.single().ringing)
    }

    @Test
    fun a_sound_this_version_does_not_know_is_the_first_one() {
        assertEquals(Sounds.HARP, Sounds.of("harp"))
        assertEquals(Sounds.MARIMBA, Sounds.of("from the future"))
        assertEquals(Sounds.entries.size, Sounds.entries.map { it.file }.distinct().size)
    }

    @Test
    fun what_rings_behind_the_one_on_the_screen() {
        val eggs = ClockTimer("e", "eggs", 1000, 0, ringing = true)
        val tea = eggs.copy(id = "t", label = "tea")
        val wake = ClockAlarm("a", "", 6, 30, ringing = true)
        assertNull(Ringer.behind(ClockState(listOf(eggs), emptyList(), 1)))
        assertEquals("Also done: Tea", Ringer.behind(ClockState(listOf(eggs, tea), emptyList(), 1)))
        assertEquals("Also done: Eggs", Ringer.behind(ClockState(listOf(eggs), listOf(wake), 1)))
        assertEquals("2 more timers are done", Ringer.behind(ClockState(listOf(eggs, tea), listOf(wake), 1)))
    }

    @Test
    fun the_day_after_the_alarm() {
        assertEquals(listOf(false, true, true, false), listOf(3, 4, 11, 12).map(MorningActivity::wakes))
        val d = Day.of(org.json.JSONObject("""{"greeting":"Good morning, Alex","script":"All of it.","sections":[{"key":"weather","text":"Sunny."},{"key":"x","text":""}]}"""))
        assertEquals(listOf("Sunny."), d.lines)
        assertEquals("Good morning, Alex", d.greeting)
        // A phone that isn't linked has no day to show.
        assertTrue(!MorningActivity.there(ctx))
    }

    @Test
    fun a_soft_one_says_it_once_and_is_gone() {
        val soft = mutableListOf<ClockTimer>()
        fun at(now: Long, vararg t: ClockTimer) = Clock.settle(ClockState(t.toList()), now, lateA, lateT, soft = soft).timers
        val rest = ClockTimer("r", "Then bench press", 90_000, 100_000, device = Clock.WEB, soft = true)
        assertEquals(listOf(rest), at(99_999, rest))
        assertTrue(at(100_200, rest).isEmpty())
        assertEquals(listOf("r"), soft.map { it.id })
        // Long over, or started on another phone: not a word, and nothing was "missed".
        assertTrue(at(100_000 + Clock.SOFT_LATE_MS + 1, rest).isEmpty())
        assertTrue(at(100_200, rest.copy(device = "bbbbbbbbbbbb")).isEmpty())
        assertEquals(1, soft.size)
        assertTrue(lateT.isEmpty())
        assertEquals(ClockState(listOf(rest)), Clock.parse(Clock.json(ClockState(listOf(rest)))))
    }

    @Test
    fun a_page_without_a_connection_can_only_hand_over_a_short_soft_one() {
        Clock.change(ctx, fromServer = true) { ClockState() }
        shadowOf(ctx.getSystemService(android.app.AlarmManager::class.java)).also { org.robolectric.shadows.ShadowAlarmManager.setCanScheduleExactAlarms(true) }
        val id = "0b0f5f0e-3c1a-4c62-9a53-2f8a8f1f6a10"
        fun take(q: String) = SoftTimerActivity.take(ctx, android.net.Uri.parse("promptly://clock/soft?$q"))
        fun there() = Clock.state.value.timers
        take("id=$id&ms=90000&label=Then%20rows")
        assertEquals(listOf(true to "Then rows"), there().map { it.soft to it.label })
        take("id=0b0f5f0e-3c1a-4c62-9a53-2f8a8f1f6a11&ms=60000")
        assertEquals(1, there().size)
        take("id=0b0f5f0e-3c1a-4c62-9a53-2f8a8f1f6a11&ms=0")
        assertTrue(there().isEmpty())
        take("id=$id&ms=${Clock.SOFT_LONGEST_MS + 1}")
        take("id=nonsense&ms=5000")
        assertTrue(there().isEmpty())
        // One of your own timers isn't its to touch.
        val mine = Clock.startTimer(ctx, 600_000, "pasta")
        take("id=${mine.id}&ms=0")
        assertEquals(listOf(mine.id), there().map { it.id })
    }
}
