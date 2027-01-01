package org.promptly.sync.watch

import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BloodGlucoseRecord
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyTemperatureRecord
import androidx.health.connect.client.records.DistanceRecord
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
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.WeightRecord
import kotlin.reflect.KClass

/**
 * What a person can let through, each with one switch. Reading only: nothing in this app asks
 * to write to Health Connect. The same list is in src/health/AndroidManifest.xml, and a test
 * holds the two together.
 *
 * [day]: the name under which a day's total goes to the server, for what is only sent as one
 * number a day. Without it every record goes by itself (a night, a walk, a weight).
 */
enum class Kind(val key: String, val title: String, val type: KClass<out Record>, val day: String? = null, val first: Boolean = false, private val also: List<KClass<out Record>> = emptyList()) {
    SLEEP("sleep", "Sleep", SleepSessionRecord::class, first = true),
    STEPS("steps", "Steps", StepsRecord::class, "steps", true),
    HEART("heart", "Heart rate", HeartRateRecord::class, "heart", true),
    RESTING("resting_hr", "Resting heart rate", RestingHeartRateRecord::class, "resting_hr", true),
    VARIABILITY("hrv", "Heart rate variability", HeartRateVariabilityRmssdRecord::class, "hrv", true),
    BREATHING("breathing", "Breathing rate", RespiratoryRateRecord::class, "breathing", true),
    SKIN("skin", "Skin temperature", SkinTemperatureRecord::class, "skin", true),
    EXERCISE("move", "Exercise", ExerciseSessionRecord::class, first = true, also = listOf(DistanceRecord::class, TotalCaloriesBurnedRecord::class)),
    WEIGHT("weight", "Weight", WeightRecord::class),
    BODY_FAT("body_fat", "Body fat", BodyFatRecord::class),
    PRESSURE("bp", "Blood pressure", BloodPressureRecord::class),
    OXYGEN("spo2", "Blood oxygen", OxygenSaturationRecord::class, "spo2"),
    GLUCOSE("glucose", "Glucose", BloodGlucoseRecord::class),
    TEMPERATURE("temperature", "Temperature", BodyTemperatureRecord::class);

    /** Android's permission without which there is nothing to read. */
    val needs: String get() = HealthPermission.getReadPermission(type)

    /** Measured while asleep: an evening's belongs to the night that is coming, so to the day after. */
    val nightly: Boolean get() = this == VARIABILITY || this == BREATHING || this == SKIN

    /** How far and how much energy: a walk is still a walk without them. */
    val extras: Set<String> get() = also.mapTo(LinkedHashSet()) { HealthPermission.getReadPermission(it) }

    companion object {
        const val BACKGROUND = HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND
        const val HISTORY = HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY

        /** Chosen beforehand: what a watch measures by itself. */
        val usual: Set<Kind> = entries.filterTo(LinkedHashSet()) { it.first }

        /** What an app older than 1.26 didn't know: offered once to who was connected already. */
        val added: Set<Kind> = linkedSetOf(VARIABILITY, BREATHING, SKIN)

        fun of(keys: Collection<String>): Set<Kind> = entries.filterTo(LinkedHashSet()) { it.key in keys }

        /** What Android is asked for, for these and nothing else. */
        fun permissions(kinds: Collection<Kind>): Set<String> = kinds.flatMapTo(LinkedHashSet()) { listOf(it.needs) + it.extras }
    }
}
