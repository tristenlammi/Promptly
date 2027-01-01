package org.promptly.sync.watch

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateGroupByDurationRequest
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.Period
import kotlin.reflect.KClass

/** What happened to a record since last time. */
sealed interface Change {
    class Here(val record: Record) : Change
    class Gone(val id: String) : Change
}

class Changes(val list: List<Change>, val next: String, val more: Boolean, val expired: Boolean = false)

/** Everything this app asks of Health Connect. Small, so that a test can stand in for it. */
interface Reading {
    suspend fun granted(): Set<String>
    suspend fun token(type: KClass<out Record>): String
    suspend fun changes(token: String): Changes

    /** Oldest first. */
    suspend fun <T : Record> records(type: KClass<T>, from: Instant, to: Instant, origin: String? = null): List<T>

    /** The oldest there is, or the newest between two moments. */
    suspend fun <T : Record> oldest(type: KClass<T>): T?
    suspend fun <T : Record> newest(type: KClass<T>, from: Instant, to: Instant, origin: String): T?

    /** A total for each day that has one, on the clock of where it was measured. Of one app, or of all without counting anything twice. */
    suspend fun totals(kind: Kind, from: LocalDate, to: LocalDate, origin: String? = null): List<Total>

    /** The steps of each stretch of an hour that has any, counted like [totals] without an origin. */
    suspend fun hours(from: Instant, to: Instant): List<Pair<Instant, Long>>

    suspend fun km(from: Instant, to: Instant, origin: String): Double?
    suspend fun kcal(from: Instant, to: Instant, origin: String): Double?
}

/** Health Connect itself. */
class HealthConnect(private val client: HealthConnectClient) : Reading {
    override suspend fun granted(): Set<String> = client.permissionController.getGrantedPermissions()

    override suspend fun token(type: KClass<out Record>): String = client.getChangesToken(ChangesTokenRequest(setOf(type)))

    override suspend fun changes(token: String): Changes {
        val r = client.getChanges(token)
        if (r.changesTokenExpired) return Changes(emptyList(), token, more = false, expired = true)
        return Changes(
            r.changes.mapNotNull {
                when (it) {
                    is UpsertionChange -> Change.Here(it.record)
                    is DeletionChange -> Change.Gone(it.recordId)
                    else -> null
                }
            },
            r.nextChangesToken, r.hasMore,
        )
    }

    override suspend fun <T : Record> records(type: KClass<T>, from: Instant, to: Instant, origin: String?): List<T> {
        val out = ArrayList<T>()
        var page: String? = null
        do {
            val r = client.readRecords(ReadRecordsRequest(type, TimeRangeFilter.between(from, to), only(origin), ascendingOrder = true, pageToken = page))
            out += r.records
            page = r.pageToken
        } while (!page.isNullOrEmpty())
        return out
    }

    override suspend fun <T : Record> oldest(type: KClass<T>): T? =
        client.readRecords(ReadRecordsRequest(type, TimeRangeFilter.before(Instant.now()), ascendingOrder = true, pageSize = 1)).records.firstOrNull()

    override suspend fun <T : Record> newest(type: KClass<T>, from: Instant, to: Instant, origin: String): T? =
        client.readRecords(ReadRecordsRequest(type, TimeRangeFilter.between(from, to), only(origin), ascendingOrder = false, pageSize = 1)).records.firstOrNull()

    override suspend fun totals(kind: Kind, from: LocalDate, to: LocalDate, origin: String?): List<Total> {
        val metrics: Set<AggregateMetric<*>> = when (kind) {
            Kind.STEPS -> setOf(StepsRecord.COUNT_TOTAL)
            Kind.HEART -> setOf(HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_MAX, HeartRateRecord.MEASUREMENTS_COUNT)
            Kind.RESTING -> setOf(RestingHeartRateRecord.BPM_AVG)
            else -> error("no totals for ${kind.key}")
        }
        val range = TimeRangeFilter.between(from.atStartOfDay(), to.plusDays(1).atStartOfDay())
        return client.aggregateGroupByPeriod(AggregateGroupByPeriodRequest(metrics, range, Period.ofDays(1), only(origin))).mapNotNull { b ->
            val day = b.startTime.toLocalDate()
            val origins = b.result.dataOrigins.mapTo(LinkedHashSet()) { it.packageName }
            when (kind) {
                Kind.STEPS -> b.result[StepsRecord.COUNT_TOTAL]?.takeIf { it > 0 }?.let { Total(day, it.toDouble(), origins = origins) }
                Kind.HEART -> b.result[HeartRateRecord.BPM_AVG]?.takeIf { it > 0 }?.let {
                    Total(day, it.toDouble(), b.result[HeartRateRecord.BPM_MIN]?.toDouble(), b.result[HeartRateRecord.BPM_MAX]?.toDouble(), b.result[HeartRateRecord.MEASUREMENTS_COUNT]?.toDouble() ?: 1.0, origins)
                }
                else -> b.result[RestingHeartRateRecord.BPM_AVG]?.takeIf { it > 0 }?.let { Total(day, it.toDouble(), n = 1.0, origins = origins) }
            }
        }
    }

    override suspend fun hours(from: Instant, to: Instant): List<Pair<Instant, Long>> =
        client.aggregateGroupByDuration(AggregateGroupByDurationRequest(setOf(StepsRecord.COUNT_TOTAL), TimeRangeFilter.between(from, to), Duration.ofHours(1)))
            .mapNotNull { b -> b.result[StepsRecord.COUNT_TOTAL]?.takeIf { it > 0 }?.let { b.startTime to it } }

    // These two are of one app and one stretch of time, so nothing is there twice, and they are added
    // up here. Health Connect's own total would leave out an app that isn't on its list of sources, and
    // for energy it fills gaps with what a body burns at rest, which nobody measured.
    override suspend fun km(from: Instant, to: Instant, origin: String): Double? =
        records(DistanceRecord::class, from.minus(Duration.ofHours(1)), to, origin).takeIf { it.isNotEmpty() }?.sumOf { it.distance.inKilometers * shared(it.startTime, it.endTime, from, to) }

    override suspend fun kcal(from: Instant, to: Instant, origin: String): Double? =
        records(TotalCaloriesBurnedRecord::class, from.minus(Duration.ofHours(1)), to, origin).takeIf { it.isNotEmpty() }?.sumOf { it.energy.inKilocalories * shared(it.startTime, it.endTime, from, to) }

    /** How much of a record falls inside. */
    private fun shared(a: Instant, b: Instant, from: Instant, to: Instant): Double {
        val long = Duration.between(a, b).toMillis()
        val inside = minOf(b, to).toEpochMilli() - maxOf(a, from).toEpochMilli()
        return if (long <= 0 || inside <= 0) 0.0 else inside.toDouble() / long
    }

    private fun only(origin: String?): Set<DataOrigin> = if (origin == null) emptySet() else setOf(DataOrigin(origin))

    companion object {
        enum class There { YES, UPDATE, NO }

        fun there(context: Context): There = when (HealthConnectClient.getSdkStatus(context)) {
            HealthConnectClient.SDK_AVAILABLE -> There.YES
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> There.UPDATE
            else -> There.NO
        }

        fun client(context: Context): HealthConnectClient = HealthConnectClient.getOrCreate(context)

        fun canBackground(client: HealthConnectClient) = has(client, HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND)
        /** Skin temperature came later to Health Connect than the rest. */
        fun canSkin(client: HealthConnectClient) = has(client, HealthConnectFeatures.FEATURE_SKIN_TEMPERATURE)
        fun canHistory(client: HealthConnectClient) = has(client, HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY)

        private fun has(client: HealthConnectClient, feature: Int) = client.features.getFeatureStatus(feature) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
    }
}
