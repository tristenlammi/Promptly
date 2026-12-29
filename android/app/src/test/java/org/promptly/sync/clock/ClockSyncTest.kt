package org.promptly.sync.clock

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** What a phone tells the server about its clock, and what it makes of the answer. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ClockSyncTest {
    private val ctx get() = RuntimeEnvironment.getApplication()
    private val me = "aaaaaaaaaaaa"
    private val now = 1_800_000_000_000L

    @Before
    fun empty() {
        Clock.change(ctx, fromServer = true) { ClockState() }
    }

    private fun timer(id: String, left: Long, device: String = me, rev: Int = 1, owner: String = "", paused: Boolean = false) = JSONObject()
        .put("id", id).put("label", "Pasta").put("total_ms", 600_000).put("left_ms", left).put("paused", paused).put("device", device).put("device_name", "Pixel")
        .put("group", "").put("group_name", "").put("owner", owner).put("ago_ms", 1000).put("rev", rev)

    private fun alarm(id: String, hour: Int = 6, on: Boolean = true, device: String = me) = JSONObject().put("id", id).put("label", "").put("hour", hour).put("minute", 30)
        .put("days", JSONArray(listOf(1, 2))).put("on", on).put("skip", JSONObject.NULL).put("sound", "birds").put("routine", "").put("device", device).put("device_name", "Tablet").put("ago_ms", 0).put("rev", 3)

    private fun answer(timers: List<JSONObject> = emptyList(), alarms: List<JSONObject> = emptyList(), gone: List<String> = emptyList()) =
        JSONObject().put("timers", JSONArray(timers)).put("alarms", JSONArray(alarms)).put("gone", JSONArray(gone)).put("cities", JSONObject.NULL)

    @Test
    fun only_what_changed_is_said_and_never_the_time_of_day() {
        val t = ClockTimer("t1", "Pasta", 600_000, now + 300_000, changed = now - 5_000)
        val s = ClockState(timers = listOf(t, t.copy(id = "t2", sent = true), t.copy(id = "t3", owner = "Ann")), gone = listOf(Gone("a9", true, now - 60_000, 4)))
        val o = ClockSync.said(s, me, "Pixel", now)
        val only = o.getJSONArray("timers").also { assertEquals(1, it.length()) }.getJSONObject(0)
        assertEquals(300_000L, only.getLong("left_ms"))
        assertEquals(5_000L, only.getLong("ago_ms"))
        assertEquals(me, only.getString("device"))
        assertTrue(only.isNull("group"))
        assertEquals("[{\"id\":\"a9\",\"ago_ms\":60000,\"rev\":4}]", o.getJSONArray("gone_alarms").toString())
        assertFalse(o.toString().contains(now.toString().take(7)))
    }

    @Test
    fun what_other_devices_have_arrives_and_only_what_should_rings_here() {
        val s = ClockSync.merged(ClockState(), ClockState(), answer(
            listOf(timer("mine", 60_000), timer("tablet", 60_000, "bbbbbbbbbbbb"), timer("web", 60_000, "web"), timer("ann", 60_000, "", owner = "Ann")),
            listOf(alarm("a", device = "bbbbbbbbbbbb"), alarm("b")),
        ), me, now)
        assertEquals(mapOf("mine" to true, "tablet" to false, "web" to true, "ann" to false), s.timers.associate { it.id to it.ringsHere })
        assertEquals(mapOf("a" to false, "b" to true), s.alarms.associate { it.id to it.ringsHere })
        assertFalse(s.unsent)
        assertEquals(now + 60_000, s.timers.first().endsAt)
    }

    @Test
    fun a_slow_connection_never_moves_the_ending() {
        val t = ClockTimer("t", "Pasta", 600_000, now + 60_000, changed = now)
        val s = ClockState(timers = listOf(t))
        assertEquals(now + 60_000, ClockSync.merged(s, s, answer(listOf(timer("t", 58_500))), me, now).timers.single().endsAt)
        // A minute added elsewhere does, and quiets one that was ringing.
        val ringing = ClockState(timers = listOf(t.copy(endsAt = now - 1000, ringing = true, sent = true)))
        val more = ClockSync.merged(ringing, ringing, answer(listOf(timer("t", 60_000))), me, now).timers.single()
        assertEquals(now + 60_000, more.endsAt)
        assertFalse(more.ringing)
        assertTrue(ClockSync.merged(ringing, ringing, answer(listOf(timer("t", -1_200))), me, now).timers.single().ringing)
    }

    @Test
    fun stopped_elsewhere_stops_here_and_changed_here_meanwhile_stays() {
        val t = ClockTimer("t", "Pasta", 600_000, now - 1000, ringing = true, changed = now - 600_000, sent = true)
        val s = ClockState(timers = listOf(t))
        assertEquals(emptyList<ClockTimer>(), ClockSync.merged(s, s, answer(gone = listOf("t")), me, now).timers)
        // You renamed it while the answer was on its way.
        val renamed = ClockState(timers = listOf(t.copy(ringing = false, endsAt = now + 60_000, label = "Rice", changed = now, sent = false)))
        val after = ClockSync.merged(renamed, s, answer(listOf(timer("t", 60_000, rev = 7))), me, now).timers.single()
        assertEquals("Rice" to 7, after.label to after.rev)
        assertFalse(after.sent)
        // You stopped it while the answer was on its way: it doesn't come back.
        val stopped = ClockState(gone = listOf(Gone("t", false, now)))
        val left = ClockSync.merged(stopped, s, answer(listOf(timer("t", 60_000, rev = 7))), me, now)
        assertEquals(emptyList<ClockTimer>(), left.timers)
        assertEquals(7, left.gone.single().rev)
        assertEquals(emptyList<Gone>(), ClockSync.merged(stopped, stopped, answer(gone = listOf("t")), me, now).gone)
    }

    @Test
    fun an_alarm_the_server_never_heard_of_is_kept_and_said_again() {
        val a = ClockAlarm("a", "", 6, 30, sent = true)
        val s = ClockState(alarms = listOf(a, a.copy(id = "b"), a.copy(id = "c", device = "bbbbbbbbbbbb")))
        val after = ClockSync.merged(s, s, answer(gone = listOf("b")), me, now)
        assertEquals(listOf("a" to false), after.alarms.map { it.id to it.sent })
    }

    @Test
    fun a_ringing_alarm_rings_on_until_it_is_really_changed() {
        val a = ClockAlarm("a", "", 6, 30, setOf(java.time.DayOfWeek.MONDAY, java.time.DayOfWeek.TUESDAY), ringing = true, at = now, sent = true)
        val s = ClockState(alarms = listOf(a))
        assertTrue(ClockSync.merged(s, s, answer(alarms = listOf(alarm("a"))), me, now).alarms.single().ringing)
        assertFalse(ClockSync.merged(s, s, answer(alarms = listOf(alarm("a", on = false))), me, now).alarms.single().ringing)
        assertFalse(ClockSync.merged(s, s, answer(alarms = listOf(alarm("a", device = "bbbbbbbbbbbb"))), me, now).alarms.single().ringing)
    }

    @Test
    fun another_account_gets_what_is_set_here_and_nothing_of_the_last_one() {
        val t = ClockTimer("t", "", 1000, now, sent = true, rev = 4)
        val s = ClockSync.anew(ClockState(timers = listOf(t, t.copy(id = "o", owner = "Ann"), t.copy(id = "d", device = "bbbbbbbbbbbb")), alarms = listOf(ClockAlarm("a", "", 6, 0, routine = "r", sent = true)), gone = listOf(Gone("x", false, 1))))
        assertEquals(listOf(Triple("t", false, 0)), s.timers.map { Triple(it.id, it.sent, it.rev) })
        assertEquals("" to false, s.alarms.single().let { it.routine to it.sent })
        assertTrue(s.gone.isEmpty())
    }

    @Test
    fun what_you_do_is_marked_and_the_number_is_kept_in_the_file() {
        Clock.change(ctx, fromServer = true) { it.copy(timers = listOf(ClockTimer("t", "", 60_000, System.currentTimeMillis() + 60_000, sent = true, rev = 5))) }
        assertFalse(Clock.state.value.unsent)
        Clock.add(ctx, "t", 60_000)
        val t = Clock.parse(Clock.json(Clock.state.value)).timers.single()
        assertEquals(false to 5, t.sent to t.rev)
        Clock.cancelTimer(ctx, "t")
        assertEquals(5, Clock.parse(Clock.json(Clock.state.value)).gone.single().rev)
    }

    @Test
    fun an_alarm_starts_its_routine_once_and_not_again_after_a_snooze() {
        val begun = mutableListOf<String>()
        Clock.rang = { _, a -> begun += a.map { it.id } }
        val at = System.currentTimeMillis()
        Clock.change(ctx, at, fromServer = true) { it.copy(alarms = listOf(ClockAlarm("a", "", 6, 30, routine = "r"), ClockAlarm("b", "", 6, 30))) }
        val due = Clock.state.value.alarms.first().at!!
        Clock.change(ctx, due + 1)
        assertEquals(listOf("a"), begun)
        Clock.snooze(ctx, "a", 60_000, due + 5)
        Clock.change(ctx, due + 60_010)
        assertTrue(Clock.state.value.alarms.first { it.id == "a" }.ringing)
        assertEquals(listOf("a"), begun)
        assertNull(Clock.state.value.alarms.first { it.id == "a" }.snoozedTo)
        Clock.rang = null
    }

    @Test
    fun a_rest_arrives_soft_and_is_told_of_soft() {
        val s = ClockSync.merged(ClockState(), ClockState(), answer(listOf(timer("r", 60_000, "web").put("soft", true), timer("t", 60_000, "web"))), me, now)
        assertEquals(mapOf("r" to true, "t" to false), s.timers.associate { it.id to it.soft })
        val o = ClockSync.said(s.copy(timers = s.timers.map { it.copy(sent = false) }), me, "Pixel", now)
        assertTrue(o.getBoolean("soft"))
        assertTrue(o.getJSONArray("timers").getJSONObject(0).getBoolean("soft"))
    }
}
