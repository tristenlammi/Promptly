package org.promptly.sync.watch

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
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.reflect.KClass

/** Health Connect with made-up things in it: it keeps a list of changes, forgets tokens, and says no when told to. */
class FakeHealth(private val zone: ZoneId) : Reading {
    val here = LinkedHashMap<String, Record>()
    private val log = ArrayList<Triple<KClass<out Record>, String, Record?>>()
    var allowed: Set<String> = Kind.permissions(Kind.entries)
    var forgotten = false
    var failing: Set<KClass<out Record>> = emptySet()
    var page = 2
    var uncounted: Set<String> = emptySet()

    fun put(vararg r: Record) = r.forEach { here[it.metadata.id] = it; log += Triple(it::class, it.metadata.id, it) }
    fun take(id: String) { here.remove(id)?.let { log += Triple(it::class, id, null) } }

    private fun check(type: KClass<out Record>) {
        if (type in failing) throw IOException("busy")
    }

    override suspend fun granted() = allowed
    override suspend fun token(type: KClass<out Record>): String { check(type); return "${type.simpleName}:${log.size}" }

    override suspend fun changes(token: String): Changes {
        val (name, at) = token.split(':')
        check(here.values.firstOrNull { it::class.simpleName == name }?.let { it::class } ?: Record::class)
        if (forgotten) return Changes(emptyList(), token, more = false, expired = true)
        val i = at.toInt()
        val part = log.drop(i).take(page)
        return Changes(part.filter { it.first.simpleName == name }.map { (_, id, r) -> if (r == null) Change.Gone(id) else Change.Here(r) }, "$name:${i + part.size}", i + part.size < log.size)
    }

    private fun start(r: Record): Instant = when (r) {
        is SleepSessionRecord -> r.startTime
        is ExerciseSessionRecord -> r.startTime
        is StepsRecord -> r.startTime
        is HeartRateRecord -> r.startTime
        is DistanceRecord -> r.startTime
        is TotalCaloriesBurnedRecord -> r.startTime
        is WeightRecord -> r.time
        is RestingHeartRateRecord -> r.time
        is OxygenSaturationRecord -> r.time
        is HeartRateVariabilityRmssdRecord -> r.time
        is RespiratoryRateRecord -> r.time
        is SkinTemperatureRecord -> r.startTime
        else -> error("not in the fake")
    }

    @Suppress("UNCHECKED_CAST")
    override suspend fun <T : Record> records(type: KClass<T>, from: Instant, to: Instant, origin: String?): List<T> {
        check(type)
        return here.values.filter { it::class == type && start(it) >= from && start(it) < to && (origin == null || it.metadata.dataOrigin.packageName == origin) }.sortedBy { start(it) } as List<T>
    }

    override suspend fun <T : Record> oldest(type: KClass<T>): T? = records(type, Instant.EPOCH, Instant.MAX).firstOrNull()
    override suspend fun <T : Record> newest(type: KClass<T>, from: Instant, to: Instant, origin: String): T? = records(type, from, to, origin).lastOrNull()

    /** Like the real one: two that counted the same steps are not added up. Here the higher of the two. */
    override suspend fun totals(kind: Kind, from: LocalDate, to: LocalDate, origin: String?): List<Total> {
        val all = records(kind.type, from.atStartOfDay(zone).toInstant(), to.plusDays(1).atStartOfDay(zone).toInstant(), origin).filter { it.metadata.dataOrigin.packageName !in uncounted }
        return all.groupBy { start(it).atZone(zone).toLocalDate() }.map { (day, rs) ->
            val origins = rs.mapTo(LinkedHashSet()) { it.metadata.dataOrigin.packageName }
            when (kind) {
                Kind.STEPS -> Total(day, rs.groupBy { it.metadata.dataOrigin.packageName }.maxOf { (_, x) -> x.sumOf { (it as StepsRecord).count } }.toDouble(), origins = origins)
                Kind.HEART -> rs.flatMap { (it as HeartRateRecord).samples.map { s -> s.beatsPerMinute } }.let { Total(day, Math.round(it.average()).toDouble(), it.min().toDouble(), it.max().toDouble(), it.size.toDouble(), origins) }
                else -> Total(day, Math.round(rs.map { (it as RestingHeartRateRecord).beatsPerMinute }.average()).toDouble(), n = 1.0, origins = origins)
            }
        }.sortedBy { it.day }
    }

    override suspend fun hours(from: Instant, to: Instant): List<Pair<Instant, Long>> {
        val all = records(StepsRecord::class, from, to)
        return all.groupBy { it.startTime.truncatedTo(java.time.temporal.ChronoUnit.HOURS) }.map { (h, rs) -> h to rs.groupBy { it.metadata.dataOrigin.packageName }.maxOf { (_, x) -> x.sumOf { it.count } } }.sortedBy { it.first }
    }

    override suspend fun km(from: Instant, to: Instant, origin: String): Double? = records(DistanceRecord::class, from, to, origin).takeIf { it.isNotEmpty() }?.sumOf { it.distance.inKilometers }
    override suspend fun kcal(from: Instant, to: Instant, origin: String): Double? = records(TotalCaloriesBurnedRecord::class, from, to, origin).takeIf { it.isNotEmpty() }?.sumOf { it.energy.inKilocalories }
}

/** Health Connect gives a record its id and time itself, so the library has no open way to make one with both. */
fun meta(id: String, changed: Instant, device: Device? = PIXEL_WATCH, origin: String = GOOGLE, method: Int = Metadata.RECORDING_METHOD_AUTOMATICALLY_RECORDED): Metadata =
    Metadata::class.java.constructors.single { it.parameterCount == 7 }.newInstance(method, id, DataOrigin(origin), changed, null, 0L, device) as Metadata

const val GOOGLE = "com.fitbit.FitbitMobile"
val PIXEL_WATCH = Device(Device.TYPE_WATCH, "Google", "Pixel Watch 4")
val PIXEL = Device(Device.TYPE_PHONE, "Google", "Pixel 10")
val SYDNEY: ZoneOffset = ZoneOffset.ofHours(11)
