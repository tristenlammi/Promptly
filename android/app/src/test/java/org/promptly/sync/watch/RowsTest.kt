package org.promptly.sync.watch

import androidx.health.connect.client.records.BloodGlucoseRecord
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyTemperatureRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.SkinTemperatureRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.SleepSessionRecord.Stage
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.BloodGlucose
import androidx.health.connect.client.units.Mass
import androidx.health.connect.client.units.Percentage
import androidx.health.connect.client.units.Pressure
import androidx.health.connect.client.units.Temperature
import androidx.health.connect.client.units.TemperatureDelta
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RowsTest {
    private val zone = ZoneId.of("Australia/Sydney")
    private fun rows(known: MutableMap<String, From> = HashMap()) = Rows("Pixel 10", zone, { if (it == "com.example.scale") "Scale  app" else null }, known)
    private val bed = Instant.parse("2026-12-28T12:00:00Z")
    private val changed = Instant.parse("2026-12-28T21:00:00.789Z")

    private fun night(stages: List<Stage>, offset: ZoneOffset? = SYDNEY, device: Device? = PIXEL_WATCH) =
        SleepSessionRecord(bed, offset, bed.plusSeconds(8 * 3600), offset, meta("s1", changed, device), stages = stages)

    private fun stage(from: Int, to: Int, what: Int) = Stage(bed.plusSeconds(from * 60L), bed.plusSeconds(to * 60L), what)

    @Test
    fun a_night_has_its_minutes_in_each_phase() {
        val o = rows().record(Kind.SLEEP, night(listOf(stage(0, 100, Stage_LIGHT), stage(100, 160, Stage_DEEP), stage(160, 170, Stage_AWAKE), stage(170, 260, Stage_REM), stage(260, 470, Stage_LIGHT), stage(470, 480, Stage_OUT))))!!.json()
        assertEquals("2026-12-28T23:00:00+11:00", o.getString("start"))
        assertEquals("2026-12-29T07:00:00+11:00", o.getString("end"))
        assertEquals(listOf(60, 90, 310, 20), listOf("deep", "rem", "light", "awake").map { o.getInt(it) })
        assertEquals("2026-12-28T21:00:00Z", o.getString("changed"))
        assertEquals("""{"name":"Pixel Watch 4","kind":"watch"}""", o.getJSONObject("source").toString())
    }

    @Test
    fun a_watch_that_only_knows_asleep_gives_the_time_awake() {
        val o = rows().record(Kind.SLEEP, night(listOf(stage(0, 400, Stage_SLEEPING), stage(400, 430, Stage_AWAKE), stage(430, 480, Stage_SLEEPING))))!!.json()
        assertEquals(30, o.getInt("awake"))
        assertFalse(o.has("light") || o.has("deep"))
        val mixed = rows().record(Kind.SLEEP, night(listOf(stage(0, 60, Stage_DEEP), stage(60, 480, Stage_SLEEPING))))!!.json()
        assertEquals(420, mixed.getInt("light"))
    }

    @Test
    fun a_night_goes_phase_by_phase() {
        fun through(vararg s: Stage) = rows().record(Kind.SLEEP, night(s.toList()))!!.json().optJSONArray("stages")?.toString()
        // Two that touch are one, and what nothing is known of is a gap.
        assertEquals("""[["light",3600],["deep",3600],["gap",600],["rem",5400],["awake",300],["light",15300]]""",
            through(stage(0, 30, Stage_LIGHT), stage(30, 60, Stage_LIGHT), stage(60, 120, Stage_DEEP), stage(130, 220, Stage_REM), stage(220, 225, Stage_AWAKE), stage(225, 480, Stage_LIGHT)))
        assertNull("one that only knows asleep or awake has no phases", through(stage(0, 400, Stage_SLEEPING), stage(400, 480, Stage_AWAKE)))
        assertNull(through())
    }

    @Test
    fun what_is_measured_asleep_belongs_to_the_morning_after() {
        fun hrv(t: String, ms: Double) = Instant.parse(t).let { HeartRateVariabilityRmssdRecord(it, SYDNEY, ms, meta("v$t", it)) }
        // 23:30, 03:00 and 06:00 are one night; 19:00 the evening after is the next one.
        val all = rows().nightly(listOf(hrv("2026-12-28T12:30:00Z", 40.0), hrv("2026-12-28T16:00:00Z", 50.0), hrv("2026-12-28T19:00:00Z", 63.0), hrv("2026-12-29T08:00:00Z", 44.0)))
        assertEquals(listOf(LocalDate.of(2026, 12, 29), LocalDate.of(2026, 12, 30)), all.map { it.first.day })
        assertEquals(listOf(51.0, 44.0), all.map { it.first.value })
        assertEquals(40.0, all[0].first.low!!, 0.0)
        assertNull(all[1].first.low)
        fun delta(c: Double) = SkinTemperatureRecord.Delta(bed.plusSeconds(60), TemperatureDelta.celsius(c))
        fun skin(d: List<SkinTemperatureRecord.Delta>) = SkinTemperatureRecord(bed, SYDNEY, bed.plusSeconds(8 * 3600), SYDNEY, meta("k", changed), d)
        val t = rows().nightly(listOf(skin(listOf(delta(-0.5), delta(-0.2))))).single().first
        assertEquals(-0.35, t.value!!, 0.001)
        assertEquals(LocalDate.of(2026, 12, 29), t.day)
        assertEquals(emptyList<Any>(), rows().nightly(listOf(skin(emptyList()))))
    }

    @Test
    fun each_minute_on_the_clock_it_was_measured_on() {
        fun beats(offset: ZoneOffset, vararg at: Pair<String, Long>) = at.map { (t, b) -> HeartRateRecord.Sample(Instant.parse(t), b) }.let { HeartRateRecord(it.first().time, offset, it.last().time.plusSeconds(1), offset, it, meta("h${at[0]}", changed)) }
        val day = LocalDate.of(2026, 12, 29)
        val m = rows().minutes(day, listOf(beats(SYDNEY, "2026-12-28T12:59:50Z" to 99, "2026-12-28T13:00:05Z" to 60, "2026-12-28T13:00:50Z" to 65, "2026-12-28T13:03:00Z" to 58)))
        assertEquals(listOf(63, 0, 0, 58), m)
        assertEquals(61, rows().minutes(day, listOf(beats(ZoneOffset.ofHours(1), "2026-12-29T07:30:00Z" to 61)))[8 * 60 + 30])
        assertEquals(emptyList<Int>(), rows().minutes(day.plusDays(3), listOf(beats(SYDNEY, "2026-12-28T13:00:05Z" to 60))))
    }

    @Test
    fun a_time_is_on_the_clock_of_where_it_was() {
        val abroad = rows().record(Kind.SLEEP, night(emptyList(), ZoneOffset.ofHours(1)))!!
        assertEquals("2026-12-28T13:00:00+01:00", abroad.json().getString("start"))
        // Without one of its own: this phone's, as it was that day (summer time here).
        assertEquals("2026-12-28T23:00:00+11:00", rows().record(Kind.SLEEP, night(emptyList(), null))!!.json().getString("start"))
        assertEquals(LocalDate.of(2026, 12, 28) to LocalDate.of(2026, 12, 29), rows().day(night(emptyList())))
    }

    @Test
    fun the_single_measurements() {
        val at = Instant.parse("2026-12-28T20:00:00Z")
        fun m(id: String) = meta(id, changed)
        fun said(k: Kind, r: androidx.health.connect.client.records.Record) = rows().record(k, r)!!.json()
        assertEquals(71.9, said(Kind.WEIGHT, WeightRecord(at, SYDNEY, Mass.kilograms(71.9), m("w"))).getDouble("value"), 0.0)
        assertEquals(18.4, said(Kind.BODY_FAT, BodyFatRecord(at, SYDNEY, Percentage(18.4), m("f"))).getDouble("value"), 0.0)
        assertEquals(36.7, said(Kind.TEMPERATURE, BodyTemperatureRecord(at, SYDNEY, m("t"), Temperature.celsius(36.7))).getDouble("value"), 0.0)
        val bp = said(Kind.PRESSURE, BloodPressureRecord(at, SYDNEY, m("b"), Pressure.millimetersOfMercury(123.6), Pressure.millimetersOfMercury(78.0)))
        assertEquals(124 to 78, bp.getInt("sys") to bp.getInt("dia"))
        assertFalse(bp.has("value") || bp.has("end"))
        val g = said(Kind.GLUCOSE, BloodGlucoseRecord(at, SYDNEY, m("g"), BloodGlucose.milligramsPerDeciliter(99.0), relationToMeal = BloodGlucoseRecord.RELATION_TO_MEAL_BEFORE_MEAL))
        assertEquals(5.5, g.getDouble("value"), 0.01)
        assertEquals("pre_meal", g.getString("context"))
        assertFalse(said(Kind.GLUCOSE, BloodGlucoseRecord(at, SYDNEY, m("g"), BloodGlucose.millimolesPerLiter(5.0))).has("context"))
    }

    @Test
    fun an_exercise_in_plain_words() {
        fun what(type: Int, title: String? = null) = Rows.what(ExerciseSessionRecord(bed, SYDNEY, bed.plusSeconds(600), SYDNEY, meta("e", changed), type, title))
        assertEquals("Walk", what(ExerciseSessionRecord.EXERCISE_TYPE_WALKING))
        assertEquals("Morning loop", what(ExerciseSessionRecord.EXERCISE_TYPE_WALKING, " Morning loop "))
        assertEquals("Tennis", what(ExerciseSessionRecord.EXERCISE_TYPE_TENNIS))
        assertEquals("Exercise", what(9999))
        val o = rows().record(Kind.EXERCISE, ExerciseSessionRecord(bed, SYDNEY, bed.plusSeconds(2520), SYDNEY, meta("e", changed), ExerciseSessionRecord.EXERCISE_TYPE_RUNNING), 3.40004, 181.6)!!.json()
        assertEquals(3.4, o.getDouble("km"), 0.0)
        assertEquals(182.0, o.getDouble("kcal"), 0.0)
        assertFalse(rows().record(Kind.EXERCISE, ExerciseSessionRecord(bed, SYDNEY, bed.plusSeconds(60), SYDNEY, meta("e", changed), 0), 0.0, null)!!.json().has("km"))
    }

    @Test
    fun who_measured_it() {
        val known = HashMap<String, From>()
        val r = rows(known)
        assertEquals(From("Pixel Watch 4", "watch"), r.from(meta("a", changed)))
        // The same app without a device: what it was last seen measuring with. Unless it was typed in.
        assertEquals(From("Pixel Watch 4", "watch"), r.from(meta("b", changed, null)))
        assertEquals("other", r.from(meta("c", changed, null, method = Metadata.RECORDING_METHOD_MANUAL_ENTRY)).kind)
        // A phone in the same app doesn't take the watch's place.
        assertEquals(From("Pixel 10", "phone"), r.from(meta("d", changed, PIXEL)))
        assertEquals("watch", known[GOOGLE]!!.kind)
        assertEquals(From("Samsung Galaxy Watch7", "watch"), r.from(meta("e", changed, Device(Device.TYPE_WATCH, "Samsung", "Galaxy Watch7"), "x")))
        assertEquals(From("Withings scale", "scale"), r.from(meta("f", changed, Device(Device.TYPE_SCALE, "Withings", null), "y")))
        assertEquals(From("Scale app", "other"), r.from(meta("g", changed, null, "com.example.scale")))
        assertEquals(From("Pixel 10", "phone"), r.from(meta("h", changed, null, "android")))
        assertEquals(60, r.from(meta("i", changed, Device(Device.TYPE_WATCH, "", "x".repeat(200)), "z")).name.length)
    }

    @Test
    fun blood_oxygen_is_averaged_here() {
        fun o(id: String, at: String, v: Double) = OxygenSaturationRecord(Instant.parse(at), SYDNEY, Percentage(v), meta(id, changed))
        val (t, who) = rows().oxygen(listOf(o("a", "2026-12-28T14:00:00Z", 95.0), o("b", "2026-12-28T15:00:00Z", 98.0))).single()
        assertEquals(LocalDate.of(2026, 12, 29), t.day)
        assertEquals(listOf(96.5, 95.0, 98.0), listOf(t.value, t.low, t.high))
        assertEquals("Pixel Watch 4", who.name)
    }

    @Test
    fun an_empty_day_says_so() {
        val o = DayRow(LocalDate.of(2026, 12, 28), "steps", null, from = From("Pixel 10", "phone"), changed = changed).json()
        assertEquals(JSONObject.NULL, o.get("value"))
        assertNull(rows().record(Kind.STEPS, androidx.health.connect.client.records.StepsRecord(bed, SYDNEY, bed.plusSeconds(60), SYDNEY, 5, meta("x", changed))))
    }

    private companion object {
        const val Stage_AWAKE = SleepSessionRecord.STAGE_TYPE_AWAKE
        const val Stage_SLEEPING = SleepSessionRecord.STAGE_TYPE_SLEEPING
        const val Stage_OUT = SleepSessionRecord.STAGE_TYPE_OUT_OF_BED
        const val Stage_LIGHT = SleepSessionRecord.STAGE_TYPE_LIGHT
        const val Stage_DEEP = SleepSessionRecord.STAGE_TYPE_DEEP
        const val Stage_REM = SleepSessionRecord.STAGE_TYPE_REM
    }
}
