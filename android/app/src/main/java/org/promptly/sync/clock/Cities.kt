package org.promptly.sync.clock

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.TimeZone

/** The world clock without its screen: places to choose from, and an hour that suits everyone. */
object Cities {
    data class Place(val name: String, val zone: String, val country: String)

    /** Cities people look for that share their time with the one the zone is named after. */
    private val MORE = listOf(
        "San Francisco" to "America/Los_Angeles", "Seattle" to "America/Los_Angeles", "San Diego" to "America/Los_Angeles", "Las Vegas" to "America/Los_Angeles", "Washington" to "America/New_York",
        "Boston" to "America/New_York", "Miami" to "America/New_York", "Atlanta" to "America/New_York", "Philadelphia" to "America/New_York", "Dallas" to "America/Chicago", "Houston" to "America/Chicago",
        "Austin" to "America/Chicago", "Montreal" to "America/Toronto", "Ottawa" to "America/Toronto", "Calgary" to "America/Edmonton", "Rio de Janeiro" to "America/Sao_Paulo",
        "Manchester" to "Europe/London", "Edinburgh" to "Europe/London", "Cardiff" to "Europe/London", "Birmingham" to "Europe/London", "Munich" to "Europe/Berlin", "Hamburg" to "Europe/Berlin", "Frankfurt" to "Europe/Berlin",
        "Cologne" to "Europe/Berlin", "Barcelona" to "Europe/Madrid", "Valencia" to "Europe/Madrid", "Milan" to "Europe/Rome", "Venice" to "Europe/Rome", "Florence" to "Europe/Rome", "Geneva" to "Europe/Zurich", "Lyon" to "Europe/Paris",
        "Nice" to "Europe/Paris", "Rotterdam" to "Europe/Amsterdam", "Krakow" to "Europe/Warsaw", "Gothenburg" to "Europe/Stockholm", "Tampere" to "Europe/Helsinki", "Porto" to "Europe/Lisbon",
        "Beijing" to "Asia/Shanghai", "Shenzhen" to "Asia/Shanghai", "Delhi" to "Asia/Kolkata", "Mumbai" to "Asia/Kolkata", "Bangalore" to "Asia/Kolkata", "Chennai" to "Asia/Kolkata", "Osaka" to "Asia/Tokyo", "Kyoto" to "Asia/Tokyo",
        "Hanoi" to "Asia/Ho_Chi_Minh", "Bali" to "Asia/Makassar", "Abu Dhabi" to "Asia/Dubai", "Tel Aviv" to "Asia/Jerusalem", "Cebu" to "Asia/Manila", "Islamabad" to "Asia/Karachi", "Cape Town" to "Africa/Johannesburg",
        "Durban" to "Africa/Johannesburg", "Canberra" to "Australia/Sydney", "Newcastle" to "Australia/Sydney", "Wollongong" to "Australia/Sydney", "Gold Coast" to "Australia/Brisbane", "Sunshine Coast" to "Australia/Brisbane",
        "Cairns" to "Australia/Brisbane", "Townsville" to "Australia/Brisbane", "Toowoomba" to "Australia/Brisbane", "Geelong" to "Australia/Melbourne", "Alice Springs" to "Australia/Darwin", "Fremantle" to "Australia/Perth",
        "Launceston" to "Australia/Hobart", "Wellington" to "Pacific/Auckland", "Christchurch" to "Pacific/Auckland", "Queenstown" to "Pacific/Auckland",
    )

    private val AREAS = setOf("Africa", "America", "Antarctica", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific")

    val all: List<Place> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        fun country(zone: String) = runCatching { android.icu.util.TimeZone.getRegion(zone) }.getOrNull()?.takeIf { it.length == 2 }?.let { Locale("", it).getDisplayCountry(Locale.getDefault()) }.orEmpty()
        val named = TimeZone.getAvailableIDs().filter { it.substringBefore('/') in AREAS && '/' in it }.map { Place(it.substringAfterLast('/').replace('_', ' '), it, country(it)) }.filter { it.country.isNotEmpty() }
        (named + MORE.map { (n, z) -> Place(n, z, country(z)) }).distinctBy { it.name to it.country }.sortedBy { it.name }
    }

    /** By city or country, the start of a name first. */
    fun find(q: String): List<Place> {
        val s = plain(q)
        if (s.isEmpty()) return emptyList()
        return all.mapNotNull { p ->
            val n = plain(p.name)
            val rank = when {
                n.startsWith(s) -> 0
                " $n".contains(" $s") -> 1
                plain(p.country).startsWith(s) -> 2
                else -> return@mapNotNull null
            }
            rank to p
        }.sortedBy { it.first }.map { it.second }.take(30)
    }

    private fun plain(s: String) = java.text.Normalizer.normalize(s.trim().lowercase(Locale.ROOT), java.text.Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").replace('-', ' ')

    /** The hour of the day there, with its minutes: 13.5. */
    fun hour(zone: ZoneId, at: Long): Float = Instant.ofEpochMilli(at).atZone(zone).let { it.hour + it.minute / 60f }

    /** How much somebody minds being rung at this hour: 0 is fine, 1 will do, more isn't. */
    internal fun minds(hour: Float): Int = when {
        hour >= 9 && hour < 20.5f -> 0
        hour >= 8 && hour < 21.5f -> 1
        hour >= 7 && hour < 22.5f -> 3
        hour >= 6 && hour < 23.5f -> 5
        else -> 9
    }

    data class Suits(val at: Long, val everyone: Boolean)

    /** The first time in the next day that suits everybody, or the one that is least bad for whoever has it worst. */
    fun suits(zones: List<ZoneId>, now: Long): Suits? {
        if (zones.isEmpty()) return null
        val quarter = 15 * 60_000L
        val from = (now + quarter - 1) / quarter * quarter
        fun cost(at: Long) = zones.map { minds(hour(it, at)) }.let { it.max() * 100 + it.sum() }
        val best = (0 until 96).map { from + it * quarter }.minBy(::cost)
        return Suits(best, cost(best) < 200)
    }

    /** What kind of hour it is there. */
    fun mood(hour: Float): String = when {
        hour < 6 || hour >= 22.5f -> "Probably asleep"
        hour < 8 -> "Early"
        hour < 17.5f -> "Daytime"
        else -> "Evening"
    }

    /** How light it is, 0 to 1, for the strips. */
    fun light(hour: Float): Float {
        val h = ((hour % 24) + 24) % 24
        fun soft(x: Float) = x.coerceIn(0f, 1f).let { it * it * (3 - 2 * it) }
        return soft((h - 5f) / 3f) * (1 - soft((h - 17.5f) / 3.5f))
    }
}
