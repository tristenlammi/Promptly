package org.promptly.sync.watch

import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray
import org.json.JSONObject
import org.promptly.sync.Refused
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** What the server says back. [mark]: which Health file this is, and since when everything is wanted again. */
class Answer(val saved: Int, val removed: Int, val mark: String?)

fun interface Post {
    /** Throws [Refused], [org.promptly.sync.Unlinked] or an IOException. */
    fun send(body: JSONObject): Answer
}

/** How a run went. [again]: worth another try by itself. [lost]: chosen, and Android doesn't allow it (any more). */
class Went(val saved: Int, val again: Boolean = false, val lost: Set<Kind> = emptySet())

/**
 * One run: what is new in Health Connect since last time, to the person's own server.
 *
 * What makes it safe to stop anywhere, and to do twice:
 * - A place in Health Connect's list of changes (its token) is only kept once the server has
 *   everything up to there. A run that fails is simply done again.
 * - Everything goes with the source's own id and time (`watch.py`): the same thing again is
 *   the same thing, and an old copy that arrives late doesn't replace a newer one.
 * - A new token is taken before a period is read, so that nothing falls in between.
 * - Health Connect forgets a token after 30 days. Then the period is read again, and what was
 *   sent and isn't there any more is taken back.
 *
 * Of beats and steps a day's own numbers go, and for the last month how the day went: each
 * minute's average heart rate and each hour's steps ([DetailRow]). Single beats stay here.
 */
class Engine(
    private val health: Reading,
    private val post: Post,
    private val book: Book,
    private val phone: String,
    private val app: (String) -> String?,
    private val zone: ZoneId = ZoneId.systemDefault(),
    private val now: () -> Instant = Instant::now,
) {
    private val known: MutableMap<String, From> = book.all("with:").mapNotNull { (k, v) -> v.split('|', limit = 2).takeIf { it.size == 2 }?.let { k to From(it[1], it[0]) } }.toMap(HashMap())
    private val rows = Rows(phone, zone, app, known)
    private val today: LocalDate get() = now().atZone(zone).toLocalDate()

    /** What one part of a run brings, and what to remember when the server has it. */
    private class Found {
        val days = ArrayList<DayRow>()
        val details = ArrayList<DetailRow>()
        val records = LinkedHashMap<String, RecordRow>()
        val deleted = LinkedHashSet<String>()
        val kept = LinkedHashMap<String, String?>()
    }

    /** [kinds]: what the person chose. [history]: they also want what is older than a month.
     *  [ask]: ask the server also with nothing to say, in case it wants everything again. */
    suspend fun run(kinds: Set<Kind>, history: Boolean, ask: Boolean = false): Went {
        if (book["floor"] == null) book["floor"] = today.minusDays(REACH).toString()
        val granted = health.granted()
        val open = kinds.filter { it.needs in granted }
        val lost = kinds - open.toSet()
        val older = history && Kind.HISTORY in granted
        var saved = 0
        var again = false
        for (round in 1..2) {
            val found = ArrayList<Found>()
            for (k in open) {
                currentCoroutineContext().ensureActive()
                // One kind that can't be read now (a permission just taken away, Health Connect busy) doesn't cost the rest.
                try {
                    found += fresh(k, granted)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: SecurityException) {
                    // Not allowed just now: when the app is next opened.
                } catch (e: Exception) {
                    again = true
                }
            }
            val answer = send(found) ?: (if (ask) post.send(Part(emptyList(), emptyList(), emptyList()).json()) else break)
            saved += answer.saved
            if (same(answer.mark)) break
            // Another Health file than last time, or everything is wanted again: from the start.
            restart(answer.mark)
            if (round == 2) again = true
        }
        if (older) for (k in open) {
            try {
                saved += back(k, granted)
            } catch (e: Busy) {
                again = true // it goes on where it stopped
            }
        }
        return Went(saved, again, lost)
    }

    /** Health Connect said no while reading: something else than the server saying no. */
    private class Busy(e: Exception) : Exception(e)

    private suspend fun <T> asking(read: suspend () -> T): T = try {
        read()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        throw Busy(e)
    }

    private fun same(mark: String?): Boolean {
        val had = book["mark"]
        if (mark == null || mark == had) return true
        if (had == null) {
            book["mark"] = mark
            return true
        }
        return false
    }

    private fun restart(mark: String?) {
        book.empty()
        book["mark"] = mark
        book["floor"] = today.minusDays(REACH).toString()
    }

    // ---- What is new

    private suspend fun fresh(k: Kind, granted: Set<String>): Found {
        val f = Found()
        val token = book["token:${k.key}"]
        val read = book["read:${k.key}"]?.let(LocalDate::parse)
        val last = LinkedHashMap<String, Change>()
        var from: LocalDate? = null
        var to: LocalDate? = null
        var next = token
        if (token != null) {
            var t: String = token
            do {
                val c = health.changes(t)
                if (c.expired) {
                    next = null
                    break
                }
                for (x in c.list) {
                    if (k.day == null) {
                        // The last word about each record counts: made and taken away in between is never sent.
                        last[if (x is Change.Here) x.record.metadata.id else (x as Change.Gone).id] = x
                        continue
                    }
                    // Of what goes as a day's number only the day matters: the beats aren't kept.
                    val (a, b) = when (x) {
                        // Health Connect doesn't say of which day it was. A month is added up in one go.
                        is Change.Gone -> today.minusDays(REACH) to today
                        is Change.Here -> { rows.from(x.record.metadata); rows.day(x.record) ?: continue }
                    }
                    from = minOf(from ?: a, a)
                    to = maxOf(to ?: b, b)
                }
                t = c.next
                next = t
            } while (c.more)
        }
        if (next == null) {
            val start = health.token(k.type)
            val since = maxOf(floor(granted), minOf(today.minusDays(REACH), read?.minusDays(2) ?: LocalDate.MAX))
            period(f, k, since, today, granted, takeBack = true)
            next = start
        } else if (k.day != null) {
            // Once a day the whole month: which app counts first is a choice in Health Connect, and
            // changing it changes totals without changing a record.
            val whole = read != today
            val a = minOf(from ?: LocalDate.MAX, if (whole) today.minusDays(REACH) else LocalDate.MAX)
            // Tonight's belongs to tomorrow, and goes then.
            val b = minOf(maxOf(to ?: LocalDate.MIN, if (whole) today else LocalDate.MIN), today)
            val since = maxOf(a, floor(granted))
            if (since <= b) days(f, k, since, b, granted, takeBack = true)
        } else {
            for ((id, c) in last) when (c) {
                is Change.Here -> record(f, k, c.record, granted)
                is Change.Gone -> f.deleted += id
            }
            // How far a walk was can come later than the walk.
            if (k == Kind.EXERCISE) for (r in health.records(ExerciseSessionRecord::class, now().minus(LATE), now().plus(AHEAD))) if (r.metadata.id !in last) record(f, k, r, granted)
        }
        f.kept["token:${k.key}"] = next
        f.kept["read:${k.key}"] = today.toString()
        return f
    }

    /** Android lets an app see 30 days back from when it was first allowed. */
    private fun floor(granted: Set<String>): LocalDate = if (Kind.HISTORY in granted) LocalDate.of(1990, 1, 1) else book["floor"]?.let(LocalDate::parse) ?: today.minusDays(REACH)

    /** From when on something missing is really gone. Allowed anew, Android shows only the 30 days
     *  before that again: what is older is out of sight then, not deleted. */
    private fun sure(from: LocalDate, granted: Set<String>): LocalDate = if (Kind.HISTORY in granted) from else maxOf(from, today.minusDays(REACH))

    /** Everything of one kind from [from] to [to]. [takeBack]: what was sent and isn't there any more goes. */
    private suspend fun period(f: Found, k: Kind, from: LocalDate, to: LocalDate, granted: Set<String>, takeBack: Boolean) {
        if (k.day != null) return days(f, k, from, to, granted, takeBack)
        val seen = HashSet<String>()
        for (r in health.records(k.type, from.atStartOfDay(zone).toInstant(), to.plusDays(1).atStartOfDay(zone).toInstant().plus(AHEAD))) {
            seen += r.metadata.id
            record(f, k, r, granted)
        }
        // Not on the first and last day: there a time zone decides what is inside.
        if (takeBack) f.deleted += book.records(k, sure(from, granted).plusDays(1), to) - seen
    }

    private suspend fun record(f: Found, k: Kind, r: Record, granted: Set<String>) {
        var km: Double? = null
        var kcal: Double? = null
        if (r is ExerciseSessionRecord) {
            val origin = r.metadata.dataOrigin.packageName
            val (far, energy) = k.extras.toList()
            if (far in granted) km = health.km(r.startTime, r.endTime, origin)
            if (energy in granted) kcal = health.kcal(r.startTime, r.endTime, origin)
        }
        val row = rows.record(k, r, km, kcal) ?: return
        newest(f, k, (row.end ?: row.start).toInstant(), row.from)
        if (book.sig(row.id) != row.sig.hashCode().toString()) f.records[row.id] = row
    }

    private suspend fun days(f: Found, k: Kind, from: LocalDate, to: LocalDate, granted: Set<String>, takeBack: Boolean) {
        val metric = k.day!!
        val sent = book.days(metric, from, to)
        // Which app measured a day, by its package name.
        val app = HashMap<LocalDate, String>()
        val totals: List<Pair<Total, From>> = if (k == Kind.OXYGEN) {
            rows.oxygen(health.records(OxygenSaturationRecord::class, from.atStartOfDay(zone).toInstant(), to.plusDays(1).atStartOfDay(zone).toInstant()))
        } else if (k.nightly) {
            // From the evening before, and a little more: a record begins before it ends.
            rows.nightly(health.records(k.type, from.minusDays(1).atStartOfDay(zone).toInstant(), to.plusDays(1).atStartOfDay(zone).toInstant()))
        } else {
            val all = health.totals(k, from, to)
            val origins = all.flatMapTo(LinkedHashSet()) { it.origins }
            // Who measured with what: the newest record of each app says.
            val a = from.atStartOfDay(zone).toInstant()
            val b = to.plusDays(1).atStartOfDay(zone).toInstant()
            for (o in origins) health.newest(k.type, a, b, o)?.let { rows.from(it.metadata) }
            val each = if (origins.size < 2) emptyMap() else origins.associateWith { o -> health.totals(k, from, to, o).associateBy { it.day } }
            all.map { t ->
                val who = if (each.isEmpty()) t.origins.firstOrNull() else Rows.most(each.mapNotNull { (o, d) -> d[t.day]?.let { o to it.n } }.toMap(), rows::from) ?: t.origins.firstOrNull()
                who?.let { app[t.day] = it }
                t to (who?.let(rows::from) ?: From(phone, From.PHONE))
            }
        }
        val at = clock()
        val there = HashSet<LocalDate>()
        for ((t, who) in totals) {
            if (t.day < from || t.day > to) continue
            there += t.day
            val had = sent[t.day]
            // The server keeps a day with the one it first heard it from, unless a second one counted more steps.
            val by = if (had == null || had.from == who || metric == "steps" && t.value > (had.steps ?: 0.0)) who else had.from
            val row = DayRow(t.day, metric, t.value, t.low, t.high, by, at)
            newest(f, k, minOf(now(), t.day.plusDays(1).atStartOfDay(zone).toInstant().minusSeconds(1)), by)
            if (had == null || had.sig != row.sig || had.from != by) {
                f.days += row
                if (t.day >= today.minusDays(REACH)) through(k, t.day, app[t.day], by)?.let { f.details += it }
            }
        }
        if (takeBack) for ((day, had) in sent) if (day !in there && day >= sure(from, granted)) f.days += DayRow(day, metric, null, from = had.from, changed = at)
    }

    /** How that day went. The day's own number is worth sending without it. */
    private suspend fun through(k: Kind, day: LocalDate, app: String?, by: From): DetailRow? {
        val a = day.atStartOfDay(zone).toInstant()
        val b = day.plusDays(1).atStartOfDay(zone).toInstant()
        val values = try {
            when (k) {
                // A record holds many beats, and may have begun before midnight; abroad, midnight was at another time.
                Kind.HEART -> rows.minutes(day, health.records(HeartRateRecord::class, a.minus(AHEAD), b.plus(AHEAD), app))
                Kind.STEPS -> rows.hours(day, health.hours(a, b))
                else -> return null
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: SecurityException) {
            return null
        }
        return if (values.isEmpty()) null else DetailRow(day, k.day!!, values, by)
    }

    /** What the server compares two sendings of the same day by: never earlier than last time, also after the phone's clock was set back. */
    private fun clock(): Instant = maxOf(now(), book["clock"]?.toLongOrNull()?.let(Instant::ofEpochSecond) ?: Instant.EPOCH)

    private fun newest(f: Found, k: Kind, at: Instant, who: From) {
        val key = "last:${k.key}"
        val had = (f.kept[key] ?: book[key])?.substringBefore('|')?.toLongOrNull() ?: 0
        if (at.epochSecond >= had) f.kept[key] = "${at.epochSecond}|${who.name}"
    }

    // ---- What is older than a month, when the person wants it

    private suspend fun back(k: Kind, granted: Set<String>): Int {
        var saved = 0
        val key = "back:${k.key}"
        if (book[key] == DONE) return 0
        // A day earlier: where it was measured, it may have been another day than here.
        val first = asking { health.oldest(k.type) }?.let { rows.day(it)?.first?.minusDays(1) }
        while (true) {
            currentCoroutineContext().ensureActive()
            val to = (book[key] ?: book["floor"])?.let(LocalDate::parse) ?: today.minusDays(REACH)
            if (first == null || to <= first) break
            val from = maxOf(first, to.minusDays(WINDOW))
            val f = Found()
            asking { period(f, k, from, to, granted, takeBack = false) }
            f.kept[key] = from.toString()
            saved += send(listOf(f))?.saved ?: 0
        }
        book[key] = DONE
        return saved
    }

    // ---- Sending

    /** In parts the server takes; remembered only when all of it is there. Null when there was nothing to say. */
    private fun send(found: List<Found>): Answer? {
        val days = found.flatMap { it.days }
        val records = found.flatMap { it.records.values }
        val deleted = found.flatMapTo(LinkedHashSet()) { it.deleted }.filter { book.sig(it) != null }
        var saved = 0
        var removed = 0
        var mark: String? = null
        for (part in parts(days, records, deleted, found.flatMap { it.details })) {
            val a = whole(part)
            saved += a.saved
            removed += a.removed
            mark = a.mark ?: mark
            // Not the file the rest was meant for: no use going on.
            if (book["mark"] != null && mark != null && mark != book["mark"]) return Answer(saved, removed, mark)
        }
        val kept = LinkedHashMap<String, String?>()
        for (f in found) kept += f.kept
        for ((k, v) in known) kept["with:$k"] = "${v.kind}|${v.name}"
        days.maxOfOrNull { it.changed }?.let { kept["clock"] = it.epochSecond.toString() }
        book.settle(days, records, deleted, kept)
        return if (days.isEmpty() && records.isEmpty() && deleted.isEmpty()) null else Answer(saved, removed, mark)
    }

    /** Too much for the server in one go: in halves. */
    private fun whole(p: Part): Answer = try {
        post.send(p.json())
    } catch (e: Refused) {
        if (e.status != 413 || p.size < 2) throw e
        val (a, b) = p.halves()
        val one = whole(a)
        val two = whole(b)
        Answer(one.saved + two.saved, one.removed + two.removed, two.mark)
    }

    class Part(val days: List<DayRow>, val records: List<RecordRow>, val deleted: List<String>, val details: List<DetailRow> = emptyList()) {
        val size get() = days.size + records.size + deleted.size + details.size

        fun json(): JSONObject = JSONObject()
            .put("days", JSONArray(days.map { it.json() })).put("records", JSONArray(records.map { it.json() })).put("deleted", JSONArray(deleted))
            .also { if (details.isNotEmpty()) it.put("details", JSONArray(details.map { d -> d.json() })) }

        fun halves(): Pair<Part, Part> {
            val list: List<Any> = days + records + deleted + details
            return of(list.take(list.size / 2)) to of(list.drop(list.size / 2))
        }
    }

    companion object {
        /** The most in one sending. The server takes far more; this keeps each one short on a slow line. */
        const val MOST = 500
        /** Days as they went are far longer. They go after everything else: the server keeps one only with its day's number. */
        const val MOST_DETAILS = 40
        const val REACH = 29L
        private const val WINDOW = 60L
        private const val DONE = "done"
        private val LATE = Duration.ofHours(48)
        private val AHEAD = Duration.ofHours(26)

        private fun of(list: List<Any>) = Part(list.filterIsInstance<DayRow>(), list.filterIsInstance<RecordRow>(), list.filterIsInstance<String>(), list.filterIsInstance<DetailRow>())

        fun parts(days: List<DayRow>, records: List<RecordRow>, deleted: List<String>, details: List<DetailRow> = emptyList()): List<Part> {
            val first = (days + records + deleted).chunked(MOST)
            val through = details.chunked(MOST_DETAILS)
            if (first.isEmpty() || through.isEmpty()) return (first + through).map(::of)
            return first.dropLast(1).map(::of) + of(first.last() + through.first()) + through.drop(1).map(::of)
        }
    }
}
