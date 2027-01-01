package org.promptly.sync.watch

import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.RespiratoryRateRecord
import androidx.health.connect.client.records.SkinTemperatureRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import androidx.health.connect.client.units.Percentage
import androidx.health.connect.client.units.TemperatureDelta
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.Refused
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** Which things go, when again, and what a failure costs: nothing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EngineTest {
    private val zone = ZoneId.of("Australia/Sydney")
    private var now = Instant.parse("2026-12-29T22:00:00Z") // the 30th, 9 in the morning
    private val today = LocalDate.of(2026, 12, 30)
    private val hc = FakeHealth(zone)
    private val book = Book(RuntimeEnvironment.getApplication(), null)
    private val sent = ArrayList<JSONObject>()
    private var mark: String? = "m1"
    private var server: (JSONObject) -> Unit = {}

    @After
    fun close() = book.close()

    private fun run(kinds: Set<Kind> = Kind.entries.toSet(), history: Boolean = false): Went = runBlocking {
        Engine(hc, { body -> server(body); sent += body; Answer(1, 0, mark) }, book, "Pixel 10", { null }, zone) { now }.run(kinds, history)
    }

    private fun at(day: LocalDate, h: Int, m: Int = 0): Instant = day.atTime(h, m).atZone(zone).toInstant()
    private fun ago(n: Long) = today.minusDays(n)

    private fun night(n: Long, id: String = "s$n", hours: Long = 8, changed: Instant = at(ago(n), 7, 5)) =
        SleepSessionRecord(at(ago(n), 7).minus(Duration.ofHours(hours)), SYDNEY, at(ago(n), 7), SYDNEY, meta(id, changed), stages = listOf(
            SleepSessionRecord.Stage(at(ago(n), 7).minus(Duration.ofHours(hours)), at(ago(n), 5), SleepSessionRecord.STAGE_TYPE_LIGHT),
            SleepSessionRecord.Stage(at(ago(n), 5), at(ago(n), 6), SleepSessionRecord.STAGE_TYPE_DEEP), SleepSessionRecord.Stage(at(ago(n), 6), at(ago(n), 7), SleepSessionRecord.STAGE_TYPE_REM)))

    private fun steps(n: Long, count: Long, id: String, device: Device = PIXEL_WATCH, origin: String = GOOGLE, h: Int = 8) = StepsRecord(at(ago(n), h), SYDNEY, at(ago(n), h, 50), SYDNEY, count, meta(id, at(ago(n), h, 55), device, origin))
    private fun weight(n: Long, kg: Double, id: String, changed: Instant = at(ago(n), 7)) = WeightRecord(at(ago(n), 7), SYDNEY, Mass.kilograms(kg), meta(id, changed, Device(Device.TYPE_SCALE, "Withings", "Body Smart"), "scale"))
    private fun walk(n: Long, id: String) = ExerciseSessionRecord(at(ago(n), 8), SYDNEY, at(ago(n), 8, 42), SYDNEY, meta(id, at(ago(n), 8, 43)), ExerciseSessionRecord.EXERCISE_TYPE_WALKING)

    private fun JSONObject.list(key: String) = getJSONArray(key).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
    private fun ids(b: JSONObject) = b.list("records").map { it.getString("id") }
    private fun gone(b: JSONObject) = b.getJSONArray("deleted").let { a -> (0 until a.length()).map { a.getString(it) } }

    @Test
    fun first_the_last_month_then_only_what_is_new() {
        hc.put(night(0), night(1), night(40), steps(1, 8000, "p1"))
        assertFalse(run().again)
        assertEquals(listOf("s1", "s0"), ids(sent.single()))
        assertEquals(8000.0, sent.single().list("days").single().getDouble("value"), 0.0)
        run()
        assertEquals("nothing new, nothing sent", 1, sent.size)
        hc.put(weight(0, 71.9, "w1"))
        run()
        assertEquals(listOf("w1"), ids(sent.last()))
        assertEquals(0, sent.last().getJSONArray("days").length())
    }

    @Test
    fun corrected_and_taken_back() {
        hc.put(night(0), weight(0, 71.9, "w1"), weight(0, 60.0, "w2"))
        run()
        hc.put(night(0, hours = 9, changed = now))
        hc.take("w1")
        hc.put(weight(0, 80.0, "w3")); hc.take("w3") // there and gone in between: nobody needs to know
        run()
        assertEquals(listOf("s0"), ids(sent.last()))
        assertEquals(listOf("w1"), gone(sent.last()))
    }

    @Test
    fun a_failed_send_is_done_again_whole() {
        hc.put(night(0), steps(0, 3000, "p1"))
        server = { throw IOException("offline") }
        assertTrue(runCatching { run() }.exceptionOrNull() is IOException)
        assertNull(book["token:sleep"])
        server = {}
        run()
        assertEquals(listOf("s0"), ids(sent.single()))
        // And later: what changed while there was no connection isn't lost.
        hc.put(night(1)); hc.take("s0")
        server = { throw IOException("offline") }
        runCatching { run() }
        hc.put(night(2))
        server = {}
        run()
        assertEquals(setOf("s1", "s2"), ids(sent.last()).toSet())
        assertEquals(listOf("s0"), gone(sent.last()))
    }

    @Test
    fun a_forgotten_token_reads_again_and_doubles_nothing() {
        hc.put(night(0), night(1), night(5), steps(1, 8000, "p1"), steps(3, 5000, "p3"))
        run()
        hc.take("s5"); hc.take("p3"); hc.put(night(2))
        hc.forgotten = true
        run()
        assertEquals(listOf("s2"), ids(sent.last()))
        assertEquals(listOf("s5"), gone(sent.last()))
        val d = sent.last().list("days").single()
        assertTrue(d.isNull("value") && d.getString("day") == ago(3).toString())
        hc.forgotten = false
        run()
        assertEquals(2, sent.size)
    }

    @Test
    fun the_phone_and_the_watch_counted_the_same_walk() {
        hc.put(steps(0, 4200, "w"), steps(0, 3900, "p", PIXEL, "android"))
        run()
        val d = sent.single().list("days").single()
        assertEquals(4200.0, d.getDouble("value"), 0.0)
        assertEquals("Pixel Watch 4", d.getJSONObject("source").getString("name"))
        // The phone was carried on without the watch: more steps, and now it knows most.
        hc.put(steps(0, 3000, "p2", PIXEL, "android", 9))
        run()
        assertEquals(6900.0, sent.last().list("days").single().getDouble("value"), 0.0)
        assertEquals("phone", sent.last().list("days").single().getJSONObject("source").getString("kind"))
    }

    @Test
    fun beats_leave_the_phone_as_averages() {
        hc.put(HeartRateRecord(at(ago(0), 8), SYDNEY, at(ago(0), 8, 30), SYDNEY, listOf(61L, 97L, 143L).mapIndexed { i, b -> HeartRateRecord.Sample(at(ago(0), 8).plusSeconds(i * 10L), b) }, meta("h", now)), RestingHeartRateRecord(at(ago(0), 7), SYDNEY, 57, meta("r", now)))
        run()
        val (heart, rest) = sent.single().list("days").sortedBy { it.getString("metric") }
        assertEquals("""[100,61,143]""", JSONArray(listOf("value", "low", "high").map { heart.getInt(it) }).toString())
        assertEquals(57, rest.getInt("value"))
        assertEquals("[100]", JSONArray(sent.single().list("details").single().getJSONArray("values").let { v -> (0 until v.length()).map(v::getInt).filter { it > 0 } }).toString())
    }

    @Test
    fun a_day_goes_again_only_when_its_number_changed() {
        hc.put(steps(0, 3000, "a"))
        run()
        hc.put(steps(0, 3000, "a")) // the same, written again
        run()
        assertEquals(1, sent.size)
        now = now.minusSeconds(7200) // the phone's clock was put back
        hc.put(steps(0, 500, "b", h = 7))
        run()
        assertEquals(3500, sent.last().list("days").single().getInt("value"))
        assertTrue(Instant.parse(sent.last().list("days").single().getString("changed")) >= Instant.parse(sent.first().list("days").single().getString("changed")))
    }

    @Test
    fun totals_that_change_without_a_record_are_seen_the_next_day() {
        hc.put(steps(1, 4000, "a"))
        hc.uncounted = setOf(GOOGLE) // not on Health Connect's list of sources
        run()
        assertEquals(0, sent.size)
        hc.uncounted = emptySet()
        run()
        assertEquals("the same day: not looked at again", 0, sent.size)
        now = now.plus(Duration.ofDays(1))
        run()
        assertEquals(4000, sent.single().list("days").single().getInt("value"))
    }

    @Test
    fun how_far_a_walk_was_may_come_later() {
        hc.put(walk(0, "e1"))
        run()
        assertFalse(sent.single().list("records").single().has("km"))
        hc.put(DistanceRecord(at(ago(0), 8), SYDNEY, at(ago(0), 8, 42), SYDNEY, Length.kilometers(3.4), meta("d", now)), TotalCaloriesBurnedRecord(at(ago(0), 8), SYDNEY, at(ago(0), 8, 42), SYDNEY, Energy.kilocalories(182.0), meta("k", now)))
        run()
        assertEquals(3.4, sent.last().list("records").single().getDouble("km"), 0.0)
        assertEquals(182, sent.last().list("records").single().getInt("kcal"))
        run()
        assertEquals(2, sent.size)
        // Without those permissions it is still a walk.
        hc.allowed = setOf(Kind.EXERCISE.needs)
        hc.put(walk(1, "e2"))
        run(setOf(Kind.EXERCISE))
        assertFalse(sent.last().list("records").first { it.getString("id") == "e2" }.has("km"))
    }

    @Test
    fun a_lot_goes_in_parts_and_smaller_when_the_server_says_so() {
        hc.page = 5000
        for (i in 0 until 1200) hc.put(weight(i % 28L, 70 + i / 1000.0, "w$i"))
        server = { if (it.getJSONArray("records").length() > 200) throw Refused(413, "too much") }
        run()
        assertEquals(1200, sent.flatMap { ids(it) }.toSet().size)
        assertEquals(1200, sent.sumOf { it.getJSONArray("records").length() })
        assertTrue(sent.all { it.getJSONArray("records").length() <= 200 })
        sent.clear()
        run()
        assertEquals(0, sent.size)
    }

    @Test
    fun one_kind_that_fails_doesnt_cost_the_rest() {
        hc.put(night(0), weight(0, 71.9, "w1"))
        hc.failing = setOf(SleepSessionRecord::class)
        assertTrue(run().again)
        assertEquals(listOf("w1"), ids(sent.single()))
        hc.failing = emptySet()
        assertFalse(run().again)
        assertEquals(listOf("s0"), ids(sent.last()))
    }

    @Test
    fun only_what_was_chosen_and_allowed() {
        hc.put(night(0), weight(0, 71.9, "w1"), steps(0, 100, "p"))
        hc.allowed = setOf(Kind.SLEEP.needs, Kind.WEIGHT.needs)
        val went = run(setOf(Kind.SLEEP, Kind.STEPS))
        assertEquals(setOf(Kind.STEPS), went.lost)
        assertEquals(listOf("s0"), ids(sent.single()))
        assertEquals(0, sent.single().getJSONArray("days").length())
    }

    @Test
    fun wanted_again_from_the_start() {
        hc.put(night(0), night(1))
        run()
        hc.put(night(2))
        mark = "m2" // turned on again on the server, or a new Health
        run()
        assertEquals(setOf("s0", "s1", "s2"), ids(sent.last()).toSet())
        assertEquals("m2", book["mark"])
        run()
        assertEquals(3, sent.size)
        // Asked for by hand: also with nothing new.
        mark = "m3"
        runBlocking { Engine(hc, { body -> sent += body; Answer(0, 0, mark) }, book, "Pixel 10", { null }, zone) { now }.run(Kind.entries.toSet(), history = false, ask = true) }
        assertEquals(listOf(0, 3), sent.takeLast(2).map { ids(it).size })
    }

    @Test
    fun older_than_a_month_only_when_asked_and_once() {
        hc.put(night(0), night(45), night(130), steps(200, 4000, "old"))
        run()
        assertEquals(listOf("s0"), ids(sent.single()))
        run(history = true)
        assertEquals("not allowed: not read", 1, sent.size)
        hc.allowed = hc.allowed + Kind.HISTORY
        hc.failing = setOf(StepsRecord::class)
        assertTrue(run(history = true).again)
        hc.failing = emptySet()
        assertFalse(run(history = true).again)
        assertEquals(listOf("s0", "s130", "s45"), sent.flatMap { ids(it) }.sorted())
        assertEquals(ago(200).toString(), sent.flatMap { it.list("days") }.single().getString("day"))
        val n = sent.size
        run(history = true)
        assertEquals(n, sent.size)
    }

    @Test
    fun a_month_away_is_read_from_where_it_stopped() {
        hc.put(night(0))
        run()
        now = now.plus(Duration.ofDays(50))
        hc.put(night(-10), night(-49))
        hc.forgotten = true
        run()
        assertEquals(setOf("s-10", "s-49"), ids(sent.last()).toSet())
        assertTrue(gone(sent.last()).isEmpty())
    }

    @Test
    fun what_is_out_of_sight_is_not_taken_back() {
        hc.allowed = hc.allowed - Kind.HISTORY
        hc.put(night(0), night(20), steps(0, 8000, "p0"), steps(20, 7000, "p20"))
        run()
        // Two months later it is allowed anew: Android shows nothing older than 30 days before that.
        now = now.plus(Duration.ofDays(60))
        hc.here.clear()
        hc.forgotten = true
        hc.put(night(-59))
        run()
        assertEquals(listOf("s-59"), ids(sent.last()))
        assertTrue(gone(sent.last()).isEmpty())
        assertEquals(0, sent.last().getJSONArray("days").length())
    }

    @Test
    fun what_came_last_is_known_for_the_screen() {
        hc.put(night(0), steps(1, 8000, "p1"))
        run()
        assertEquals("${at(today, 7).epochSecond}|Pixel Watch 4", book["last:sleep"])
        assertTrue(book["last:steps"]!!.endsWith("|Pixel Watch 4"))
        assertNull(book["last:weight"])
    }

    /**
     * What this app sends, held in a file that the server's own test reads too
     * (backend/tests/test_health_phone.py): neither side can change alone. To make it anew after
     * a change here: delete the file and run this.
     */
    private fun beats(n: Long, id: String, vararg at: Pair<Int, Long>, h: Int = 8) = HeartRateRecord(at(ago(n), h), SYDNEY, at(ago(n), h, 59), SYDNEY, at.map { (m, b) -> HeartRateRecord.Sample(at(ago(n), h, m), b) }, meta(id, at(ago(n), h, 59)))

    @Test
    fun how_the_day_went_goes_with_its_number_and_only_then() {
        hc.put(beats(0, "h0", 0 to 61, 5 to 90), steps(0, 800, "p0"), steps(0, 300, "p1", h = 7), beats(40, "h40", 0 to 60))
        run(history = true)
        val d = sent.flatMap { if (it.has("details")) it.list("details") else emptyList() }
        assertEquals("only the last month as it went", setOf("heart" to today.toString(), "steps" to today.toString()), d.map { it.getString("metric") to it.getString("day") }.toSet())
        val heart = d.first { it.getString("metric") == "heart" }.getJSONArray("values")
        assertEquals(listOf(8 * 60 + 6, 61, 0, 90), listOf(heart.length(), heart.getInt(480), heart.getInt(481), heart.getInt(485)))
        assertEquals("[0,0,0,0,0,0,0,300,800]", d.first { it.getString("metric") == "steps" }.getJSONArray("values").toString())
        val was = sent.size
        run()
        assertEquals("nothing new, nothing sent", was, sent.size)
        hc.put(beats(0, "h1", 30 to 75))
        run()
        assertEquals(listOf("heart"), sent.last().list("details").map { it.getString("metric") })
    }

    @Test
    fun the_details_come_after_the_numbers_they_belong_to() {
        val by = From("w", "watch")
        val days = (0 until 60L).map { DayRow(ago(it % 30), if (it < 30) "heart" else "steps", 60.0, from = by, changed = now) }
        val details = (0 until 60L).map { DetailRow(ago(it % 30), if (it < 30) "heart" else "steps", listOf(1), by) }
        val parts = Engine.parts(days, emptyList(), emptyList(), details)
        assertEquals(listOf(60 to 40, 0 to 20), parts.map { it.days.size to it.details.size })
        val (a, b) = parts[0].halves()
        assertEquals("the numbers first here too", listOf(50 to 0, 10 to 40), listOf(a, b).map { it.days.size to it.details.size })
        assertFalse(a.json().has("details"))
    }

    @Test
    fun tonight_belongs_to_tomorrow_and_goes_then() {
        fun hrv(d: Long, h: Int, id: String, ms: Double = 48.0) = HeartRateVariabilityRmssdRecord(at(ago(d), h), SYDNEY, ms, meta(id, at(ago(d), h)))
        now = at(today, 21)
        hc.put(hrv(0, 3, "v0"), hrv(0, 20, "v1"))
        run()
        assertEquals(listOf(today.toString()), sent.single().list("days").map { it.getString("day") })
        now = at(today.plusDays(1), 8)
        hc.put(hrv(-1, 3, "v2", 58.0))
        run()
        val d = sent.last().list("days").single { it.getString("day") == today.plusDays(1).toString() }
        assertEquals("the evening before counts along", 53.0, d.getDouble("value"), 0.0)
    }

    @Test
    fun what_is_sent_is_what_the_server_is_tested_with() {
        hc.put(
            night(0), night(1), steps(0, 4200, "p0"), steps(0, 3900, "q0", PIXEL, "android"), steps(1, 9100, "p1"), walk(0, "e1"),
            DistanceRecord(at(ago(0), 8), SYDNEY, at(ago(0), 8, 42), SYDNEY, Length.kilometers(3.4), meta("d", now)), TotalCaloriesBurnedRecord(at(ago(0), 8), SYDNEY, at(ago(0), 8, 42), SYDNEY, Energy.kilocalories(182.0), meta("k", now)),
            weight(0, 71.9, "w1"), RestingHeartRateRecord(at(ago(0), 7), SYDNEY, 57, meta("r", now)), OxygenSaturationRecord(at(ago(0), 3), SYDNEY, Percentage(96.0), meta("o", now)),
            HeartRateRecord(at(ago(0), 8), SYDNEY, at(ago(0), 8, 30), SYDNEY, listOf(61L, 143L).mapIndexed { i, b -> HeartRateRecord.Sample(at(ago(0), 8, i), b) }, meta("h", now)),
            HeartRateVariabilityRmssdRecord(at(ago(0), 3), SYDNEY, 48.3, meta("v", now)), RespiratoryRateRecord(at(ago(0), 3), SYDNEY, 14.2, meta("b", now)),
            SkinTemperatureRecord(at(ago(1), 23), SYDNEY, at(ago(0), 7), SYDNEY, meta("t", now), listOf(SkinTemperatureRecord.Delta(at(ago(0), 1), TemperatureDelta.celsius(-0.3)))),
        )
        run()
        now = now.plusSeconds(3600)
        hc.put(night(0, hours = 9, changed = now), weight(0, 72.4, "w1", now))
        hc.take("e1"); hc.take("p1")
        run()
        val all = JSONObject().put("now", "2026-12-30T10:00:00+11:00").put("sends", JSONArray(sent)).toString(1) + "\n"
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "backend/tests/data") }.first { it.isDirectory }.resolve("health_phone_sends.json")
        if (!file.exists()) file.writeText(all)
        assertEquals(JSONObject(file.readText()).toString(), JSONObject(all).toString())
    }
}
