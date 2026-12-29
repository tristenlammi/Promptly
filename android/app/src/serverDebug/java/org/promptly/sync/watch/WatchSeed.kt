package org.promptly.sync.watch

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.SleepSessionRecord.Stage
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import androidx.health.connect.client.units.Percentage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Debug builds, adb only: made-up readings in Health Connect, as a watch and a phone would put
 * them there. Needs the WRITE permissions (`adb shell pm grant`).
 *
 * adb shell am broadcast -n org.promptly.app/org.promptly.sync.watch.WatchSeed --ei days 5
 * --ez wipe true: takes away what it wrote. --ez weight true: only one more weight.
 * --ez night true: takes away last night. --ez read true: what the silent push does.
 */
class WatchSeed : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getBooleanExtra("read", false)) return Watch.asked(context)
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            val r = runCatching { seed(HealthConnectClient.getOrCreate(context), intent) }
            Log.i("WatchSeed", r.fold({ "wrote $it" }, { "failed: ${it.javaClass.simpleName} ${it.message}" }))
            pending.finish()
        }
    }

    private suspend fun seed(c: HealthConnectClient, i: Intent): Int {
        val zone = ZoneId.systemDefault()
        val now = Instant.now()
        val today = LocalDate.now(zone)
        val watch = Metadata.autoRecorded(Device(Device.TYPE_WATCH, "Google", "Pixel Watch 4"))
        val phone = Metadata.autoRecorded(Device(Device.TYPE_PHONE, "Google", "Pixel 10"))
        val scale = Metadata.autoRecorded(Device(Device.TYPE_SCALE, "Withings", "Body Smart"))
        fun at(day: LocalDate, h: Int, m: Int = 0): Instant = day.atTime(h, m).atZone(zone).toInstant()
        fun off(t: Instant) = zone.rules.getOffset(t)
        if (i.getBooleanExtra("wipe", false)) {
            val all = TimeRangeFilter.before(now.plusSeconds(86_400))
            for (k in listOf(SleepSessionRecord::class, StepsRecord::class, HeartRateRecord::class, RestingHeartRateRecord::class, ExerciseSessionRecord::class, DistanceRecord::class, TotalCaloriesBurnedRecord::class, WeightRecord::class, OxygenSaturationRecord::class)) c.deleteRecords(k, all)
            return 0
        }
        if (i.getBooleanExtra("night", false)) {
            c.deleteRecords(SleepSessionRecord::class, TimeRangeFilter.between(at(today.minusDays(1), 20), now))
            return 0
        }
        val out = ArrayList<Record>()
        if (i.getBooleanExtra("weight", false)) out += WeightRecord(now.minusSeconds(60), off(now), Mass.kilograms(71.9), scale)
        else for (n in 0 until i.getIntExtra("days", 5)) {
            val day = today.minusDays(n.toLong())
            fun put(end: Instant, r: () -> Record) { if (end <= now) out += r() }
            val bed = at(day.minusDays(1), 22, 40 + n % 15)
            val up = at(day, 6, 25 + n % 20)
            put(up) {
                val part = (up.epochSecond - bed.epochSecond) / 8
                val kinds = listOf(Stage(bed, bed.plusSeconds(part), 4), Stage(bed.plusSeconds(part), bed.plusSeconds(part * 3), 5), Stage(bed.plusSeconds(part * 3), bed.plusSeconds(part * 4), 6), Stage(bed.plusSeconds(part * 4), bed.plusSeconds(part * 4 + 600), 1), Stage(bed.plusSeconds(part * 4 + 600), bed.plusSeconds(part * 6), 4), Stage(bed.plusSeconds(part * 6), bed.plusSeconds(part * 7), 5), Stage(bed.plusSeconds(part * 7), up, 6))
                SleepSessionRecord(bed, off(bed), up, off(up), watch, stages = kinds)
            }
            // The phone in a pocket and the watch on a wrist count the same walk.
            put(at(day, 9)) { StepsRecord(at(day, 8), off(at(day, 8)), at(day, 9), off(at(day, 9)), 4200L + n * 310, watch) }
            put(at(day, 9)) { StepsRecord(at(day, 8, 5), off(at(day, 8)), at(day, 8, 55), off(at(day, 9)), 3900L + n * 300, phone) }
            for (h in 0..23) put(at(day, h, 30)) { HeartRateRecord(at(day, h), off(at(day, h)), at(day, h, 30), off(at(day, h)), (0..5).map { HeartRateRecord.Sample(at(day, h, it * 5), 54L + (h * 7 + it * 3 + n) % 40) }, watch) }
            put(at(day, 7)) { RestingHeartRateRecord(at(day, 7), off(at(day, 7)), 57L + n % 3, watch) }
            put(at(day, 7)) { OxygenSaturationRecord(at(day, 7), off(at(day, 7)), Percentage(96.0 + n % 2), watch) }
            if (n % 2 == 0) {
                val (a, b) = at(day, 8) to at(day, 8, 42)
                put(b) { ExerciseSessionRecord(a, off(a), b, off(b), watch, ExerciseSessionRecord.EXERCISE_TYPE_WALKING) }
                put(b) { DistanceRecord(a, off(a), b, off(b), Length.kilometers(3.4), watch) }
                put(b) { TotalCaloriesBurnedRecord(a, off(a), b, off(b), Energy.kilocalories(182.0), watch) }
            }
        }
        c.insertRecords(out)
        return out.size
    }
}
