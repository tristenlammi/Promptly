package org.promptly.sync.watch

import androidx.health.connect.client.records.BloodGlucoseRecord
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyTemperatureRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RespiratoryRateRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SkinTemperatureRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

/** Who measured it: "Pixel Watch 4", a watch. */
data class From(val name: String, val kind: String) {
    fun json(): JSONObject = JSONObject().put("name", name).put("kind", kind)

    companion object {
        const val WATCH = "watch"
        const val PHONE = "phone"
        const val SCALE = "scale"
        const val OTHER = "other"
    }
}

/** A day's own number, as `watch.DayIn` on the server takes it. Without a [value] there is nothing left of that day. */
data class DayRow(val day: LocalDate, val metric: String, val value: Double?, val low: Double? = null, val high: Double? = null, val from: From, val changed: Instant) {
    fun json(): JSONObject = JSONObject().put("day", day.toString()).put("metric", metric).put("value", value ?: JSONObject.NULL)
        .also { o -> low?.let { o.put("low", it) }; high?.let { o.put("high", it) } }
        .put("source", from.json()).put("changed", stamp(changed))

    /** The same number from the same one isn't sent again. */
    val sig: String get() = "$value|$low|$high"
}

/** What was measured through one day, as `watch.DetailIn` takes it: each minute's average heart rate, or each hour's steps. 0 where there is nothing. */
data class DetailRow(val day: LocalDate, val metric: String, val values: List<Int>, val from: From) {
    fun json(): JSONObject = JSONObject().put("day", day.toString()).put("metric", metric).put("values", JSONArray(values)).put("source", from.json())
}

/** One thing with a time of its own, as `watch.RecordIn` takes it. */
data class RecordRow(val id: String, val kind: Kind, val start: OffsetDateTime, val end: OffsetDateTime?, val from: From, val changed: Instant, val more: Map<String, Any>) {
    fun json(): JSONObject = JSONObject().put("id", id).put("type", kind.key).put("start", said(start))
        .also { o -> end?.let { o.put("end", said(it)) }; for ((k, v) in more) o.put(k, if (v is List<*>) JSONArray(v.map { if (it is Phase) JSONArray(listOf(it.what, it.seconds)) else it }) else v) }
        .put("source", from.json()).put("changed", stamp(changed))

    val sig: String get() = "${said(start)}|${end?.let(::said)}|${changed.epochSecond}|$more|$from"
}

/** One phase of a night, and how long it went on. */
data class Phase(val what: String, val seconds: Long)

private fun said(t: OffsetDateTime): String = t.truncatedTo(ChronoUnit.SECONDS).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
private fun stamp(t: Instant): String = said(t.atOffset(ZoneOffset.UTC))

/** A day's totals as Health Connect adds them up. [n]: how much was measured, to tell who did most of it. */
data class Total(val day: LocalDate, val value: Double, val low: Double? = null, val high: Double? = null, val n: Double = value, val origins: Set<String> = emptySet())

/** Turns what Health Connect has into what the server takes. No reading of anything in here. */
class Rows(
    /** This phone's own name, for what it counted itself. */
    private val phone: String,
    /** The phone's time zone, for a record that doesn't say its own. */
    private val zone: ZoneId,
    /** An app's name as the phone shows it. */
    private val app: (String) -> String?,
    /** What each app was last seen measuring with. */
    private val known: MutableMap<String, From>,
) {
    /** When it was, on the clock of the place it was. */
    private fun local(at: Instant, offset: ZoneOffset?): OffsetDateTime = at.atOffset(offset ?: zone.rules.getOffset(at))

    /** From when to when; the same twice for what was measured at one moment. */
    private fun time(r: Record): Pair<OffsetDateTime, OffsetDateTime>? = when (r) {
        is SleepSessionRecord -> local(r.startTime, r.startZoneOffset) to local(r.endTime, r.endZoneOffset)
        is ExerciseSessionRecord -> local(r.startTime, r.startZoneOffset) to local(r.endTime, r.endZoneOffset)
        is StepsRecord -> local(r.startTime, r.startZoneOffset) to local(r.endTime, r.endZoneOffset)
        is HeartRateRecord -> local(r.startTime, r.startZoneOffset) to local(r.endTime, r.endZoneOffset)
        is RestingHeartRateRecord -> local(r.time, r.zoneOffset).let { it to it }
        is OxygenSaturationRecord -> local(r.time, r.zoneOffset).let { it to it }
        is HeartRateVariabilityRmssdRecord -> local(r.time, r.zoneOffset).let { it to it }
        is RespiratoryRateRecord -> local(r.time, r.zoneOffset).let { it to it }
        is SkinTemperatureRecord -> local(r.startTime, r.startZoneOffset) to local(r.endTime, r.endZoneOffset)
        is WeightRecord -> local(r.time, r.zoneOffset).let { it to it }
        is BodyFatRecord -> local(r.time, r.zoneOffset).let { it to it }
        is BloodPressureRecord -> local(r.time, r.zoneOffset).let { it to it }
        is BloodGlucoseRecord -> local(r.time, r.zoneOffset).let { it to it }
        is BodyTemperatureRecord -> local(r.time, r.zoneOffset).let { it to it }
        else -> null
    }

    fun day(r: Record): Pair<LocalDate, LocalDate>? = time(r)?.let { (a, b) ->
        if (r is HeartRateVariabilityRmssdRecord || r is RespiratoryRateRecord || r is SkinTemperatureRecord) waking(b).let { it to it } else a.toLocalDate() to b.toLocalDate()
    }

    /** The day somebody wakes up on: from six in the evening, that is the next one. */
    private fun waking(t: OffsetDateTime): LocalDate = t.plusHours(24L - EVENING).toLocalDate()

    fun from(m: Metadata): From {
        val origin = m.dataOrigin.packageName
        val byHand = m.recordingMethod == Metadata.RECORDING_METHOD_MANUAL_ENTRY
        val device = m.device
        if (device != null && (device.type != Device.TYPE_UNKNOWN || !device.model.isNullOrBlank())) {
            val f = From(name(device), kind(device.type))
            // A watch says more about who does the measuring in an app than the phone it runs on.
            if (!byHand && (f.kind != From.PHONE || known[origin]?.kind != From.WATCH)) known[origin] = f
            return f
        }
        if (own(origin)) return From(phone, From.PHONE)
        return known[origin]?.takeUnless { byHand } ?: From(tidy(app(origin) ?: "Another app"), From.OTHER)
    }

    fun from(origin: String): From = if (own(origin)) From(phone, From.PHONE) else known[origin] ?: From(tidy(app(origin) ?: "Another app"), From.OTHER)

    /** Steps the phone counts by itself carry one of Health Connect's own names. */
    private fun own(origin: String) = origin == "android" || origin.startsWith("com.android.healthconnect.phone")

    private fun kind(type: Int) = when (type) {
        Device.TYPE_WATCH, Device.TYPE_FITNESS_BAND -> From.WATCH
        Device.TYPE_PHONE -> From.PHONE
        Device.TYPE_SCALE -> From.SCALE
        else -> From.OTHER
    }

    private fun name(d: Device): String {
        val maker = d.manufacturer?.trim().orEmpty()
        val model = d.model?.trim().orEmpty()
        val what = when (d.type) {
            Device.TYPE_WATCH -> "watch"
            Device.TYPE_FITNESS_BAND -> "band"
            Device.TYPE_PHONE -> return tidy(model.ifEmpty { phone })
            Device.TYPE_SCALE -> "scale"
            Device.TYPE_RING -> "ring"
            Device.TYPE_CHEST_STRAP -> "chest strap"
            else -> "device"
        }
        return tidy(
            when {
                model.isEmpty() -> if (maker.isEmpty()) what.replaceFirstChar { it.uppercase() } else "$maker $what"
                maker.isEmpty() || maker.equals("Google", true) || model.startsWith(maker, true) -> model
                else -> "$maker $model"
            },
        )
    }

    private fun tidy(s: String) = s.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ").take(60).trim().ifEmpty { "Another app" }

    // ---- One record

    /** Null for what isn't one of ours to send by itself. [km] and [kcal]: only for exercise. */
    fun record(kind: Kind, r: Record, km: Double? = null, kcal: Double? = null): RecordRow? {
        val m = r.metadata
        val (start, end) = time(r) ?: return null
        fun long(more: Map<String, Any>) = RecordRow(m.id, kind, start, end, from(m), m.lastModifiedTime, more)
        fun at(more: Map<String, Any>) = RecordRow(m.id, kind, start, null, from(m), m.lastModifiedTime, more)
        return when (r) {
            is SleepSessionRecord -> long(phases(r).let { p -> if (p.keys.any { it != "awake" }) p + ("stages" to through(r)) else p })
            is ExerciseSessionRecord -> long(
                buildMap {
                    put("what", what(r))
                    km?.takeIf { it > 0 }?.let { put("km", round(it, 3)) }
                    kcal?.takeIf { it > 0 }?.let { put("kcal", round(it, 0)) }
                },
            )
            is WeightRecord -> at(mapOf("value" to round(r.weight.inKilograms, 3)))
            is BodyFatRecord -> at(mapOf("value" to round(r.percentage.value, 2)))
            is BloodPressureRecord -> at(mapOf("sys" to Math.round(r.systolic.inMillimetersOfMercury), "dia" to Math.round(r.diastolic.inMillimetersOfMercury)))
            is BloodGlucoseRecord -> at(
                buildMap {
                    put("value", round(r.level.inMillimolesPerLiter, 2))
                    when (r.relationToMeal) {
                        BloodGlucoseRecord.RELATION_TO_MEAL_FASTING -> put("context", "fasting")
                        BloodGlucoseRecord.RELATION_TO_MEAL_BEFORE_MEAL -> put("context", "pre_meal")
                        BloodGlucoseRecord.RELATION_TO_MEAL_AFTER_MEAL -> put("context", "post_meal")
                        BloodGlucoseRecord.RELATION_TO_MEAL_GENERAL -> put("context", "random")
                    }
                },
            )
            is BodyTemperatureRecord -> at(mapOf("value" to round(r.temperature.inCelsius, 2)))
            else -> null
        }
    }

    /** Minutes in each phase. A watch that only knows "asleep" gives the time awake, and the server works out the rest. */
    private fun phases(r: SleepSessionRecord): Map<String, Any> {
        val time = HashMap<String, Duration>()
        var plain = Duration.ZERO
        for (s in r.stages) {
            val d = Duration.between(s.startTime, s.endTime)
            val name = when (s.stage) {
                SleepSessionRecord.STAGE_TYPE_DEEP -> "deep"
                SleepSessionRecord.STAGE_TYPE_REM -> "rem"
                SleepSessionRecord.STAGE_TYPE_LIGHT -> "light"
                SleepSessionRecord.STAGE_TYPE_AWAKE, SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED, SleepSessionRecord.STAGE_TYPE_OUT_OF_BED -> "awake"
                SleepSessionRecord.STAGE_TYPE_SLEEPING -> { plain += d; null }
                else -> null
            } ?: continue
            time[name] = (time[name] ?: Duration.ZERO) + d
        }
        // Asleep without a phase, on a night that has phases too: it still was sleep.
        if (time.keys.any { it != "awake" } && !plain.isZero) time["light"] = (time["light"] ?: Duration.ZERO) + plain
        return listOf("deep", "rem", "light", "awake").mapNotNull { k -> time[k]?.let { Math.round(it.seconds / 60.0).toInt() }?.takeIf { it > 0 }?.let { k to it } }.toMap()
    }

    /** The same phases, one after the other, from falling in bed to getting up. Empty when the watch knows none. */
    private fun through(r: SleepSessionRecord): List<Phase> {
        val out = ArrayList<Phase>()
        fun add(what: String, from: Instant, to: Instant) {
            val s = Duration.between(from, to).seconds
            if (s <= 0) return
            val last = out.lastOrNull()
            if (last?.what == what) out[out.size - 1] = Phase(what, last.seconds + s) else out += Phase(what, s)
        }
        var at = r.startTime
        for (s in r.stages.sortedBy { it.startTime }) {
            val from = maxOf(s.startTime, at)
            if (s.endTime <= from) continue
            add("gap", at, from)
            add(
                when (s.stage) {
                    SleepSessionRecord.STAGE_TYPE_DEEP -> "deep"
                    SleepSessionRecord.STAGE_TYPE_REM -> "rem"
                    SleepSessionRecord.STAGE_TYPE_LIGHT, SleepSessionRecord.STAGE_TYPE_SLEEPING -> "light"
                    SleepSessionRecord.STAGE_TYPE_AWAKE, SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED, SleepSessionRecord.STAGE_TYPE_OUT_OF_BED -> "awake"
                    else -> "gap"
                },
                from, minOf(s.endTime, r.endTime),
            )
            at = s.endTime
        }
        add("gap", at, r.endTime)
        return out
    }

    // ---- A day's numbers

    /** Blood oxygen has no totals of its own in Health Connect: the day's average, lowest and highest are made here. */
    fun oxygen(all: List<OxygenSaturationRecord>): List<Pair<Total, From>> =
        all.groupBy { local(it.time, it.zoneOffset).toLocalDate() }.toSortedMap().map { (day, rs) ->
            val v = rs.map { it.percentage.value }
            val who = rs.groupingBy { from(it.metadata) }.eachCount().maxBy { it.value }.key
            Total(day, round(v.average(), 1), v.min(), v.max(), v.size.toDouble()) to who
        }

    /** What is measured while asleep: one number for each night. */
    fun nightly(all: List<Record>): List<Pair<Total, From>> =
        all.mapNotNull { r ->
            val v = when (r) {
                is HeartRateVariabilityRmssdRecord -> r.heartRateVariabilityMillis
                is RespiratoryRateRecord -> r.rate
                // How far from their own usual; without that there is nothing to compare.
                is SkinTemperatureRecord -> r.deltas.takeIf { it.isNotEmpty() }?.map { it.delta.inCelsius }?.average()
                else -> null
            } ?: return@mapNotNull null
            Triple(day(r)!!.second, v, r)
        }.groupBy { it.first }.toSortedMap().map { (day, rs) ->
            val v = rs.map { it.second }
            val who = rs.groupingBy { from(it.third.metadata) }.eachCount().maxBy { it.value }.key
            val more = v.size > 1
            Total(day, round(v.average(), 2), if (more) round(v.min(), 2).takeIf { it >= 0 } else null, if (more) round(v.max(), 2).takeIf { it >= 0 } else null, v.size.toDouble()) to who
        }

    /** Each minute's average of one day, on the clock of where it was measured. */
    fun minutes(day: LocalDate, all: List<HeartRateRecord>): List<Int> {
        val sum = LongArray(1440)
        val n = IntArray(1440)
        for (r in all) for (s in r.samples) {
            val t = local(s.time, r.startZoneOffset)
            if (t.toLocalDate() != day) continue
            val m = t.hour * 60 + t.minute
            sum[m] += s.beatsPerMinute
            n[m]++
        }
        return (0 until 1440).map { if (n[it] == 0) 0 else Math.round(sum[it].toDouble() / n[it]).toInt() }.dropLastWhile { it == 0 }
    }

    /** Each hour's steps of one day, on this phone's clock. */
    fun hours(day: LocalDate, all: List<Pair<Instant, Long>>): List<Int> {
        val out = LongArray(24)
        for ((at, n) in all) at.atZone(zone).let { if (it.toLocalDate() == day) out[it.hour] += n }
        return out.map { it.toInt() }.dropLastWhile { it == 0 }
    }

    companion object {
        /** From this hour on, what is measured in bed belongs to the night that is coming. */
        const val EVENING = 18

        fun round(v: Double, digits: Int): Double = Math.pow(10.0, digits.toDouble()).let { Math.round(v * it) / it }

        /** Who a day's total is from: whoever measured most of it, of [each] app's own. A watch goes before the rest at the same count. */
        fun most(each: Map<String, Double>, from: (String) -> From): String? =
            each.entries.sortedWith(compareByDescending<Map.Entry<String, Double>> { it.value }.thenByDescending { from(it.key).kind == From.WATCH }.thenBy { it.key }).firstOrNull()?.key

        /** "Walk": what the person calls it if they named it, else what kind it is. */
        fun what(r: ExerciseSessionRecord): String {
            r.title?.trim()?.takeIf { it.isNotEmpty() && it.length <= 40 }?.let { return it }
            return SAID[r.exerciseType] ?: ExerciseSessionRecord.EXERCISE_TYPE_INT_TO_STRING_MAP[r.exerciseType]?.replace('_', ' ')?.trim()?.replaceFirstChar { it.uppercase() }?.take(40) ?: "Exercise"
        }

        private val SAID = with(ExerciseSessionRecord) {
            mapOf(
                EXERCISE_TYPE_OTHER_WORKOUT to "Exercise", EXERCISE_TYPE_WALKING to "Walk", EXERCISE_TYPE_RUNNING to "Run", EXERCISE_TYPE_RUNNING_TREADMILL to "Treadmill",
                EXERCISE_TYPE_BIKING to "Bike ride", EXERCISE_TYPE_BIKING_STATIONARY to "Exercise bike", EXERCISE_TYPE_HIKING to "Hike", EXERCISE_TYPE_SWIMMING_POOL to "Swim",
                EXERCISE_TYPE_SWIMMING_OPEN_WATER to "Open water swim", EXERCISE_TYPE_STRENGTH_TRAINING to "Strength", EXERCISE_TYPE_WEIGHTLIFTING to "Weights",
                EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING to "Intervals", EXERCISE_TYPE_FOOTBALL_AUSTRALIAN to "Australian football", EXERCISE_TYPE_FOOTBALL_AMERICAN to "American football",
                EXERCISE_TYPE_FRISBEE_DISC to "Frisbee", EXERCISE_TYPE_ROWING_MACHINE to "Rowing machine", EXERCISE_TYPE_DANCING to "Dance",
            )
        }
    }
}
