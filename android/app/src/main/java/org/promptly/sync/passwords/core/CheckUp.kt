// The check-up: every login once, under its worst reason, worst first (D195). All of it is worked
// out on the phone. For leaks the first five characters of a password's hash go out, through the
// server. What was found stays here, sealed; it never syncs. The Kotlin twin of checkup.ts.
package org.promptly.sync.passwords.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant

object CheckUp {
    enum class Reason { Leaked, Easy, Reused, Old }

    /** `times`: how often a leaked one was seen. `others`: how many more logins have the same. */
    data class Finding(val item: Item, val reason: Reason, val times: Int = 0, val others: Int = 0)

    /** What's known about one login's password: `mark` says which password that was. */
    data class Known(val mark: String, val score: Int, val leaks: Int?)
    data class Note(val at: Long?, val known: Map<String, Known>) {
        fun toJson(): JsonObject = buildJsonObject {
            put("v", 1)
            put("at", at?.let { JsonPrimitive(isoNow(Instant.ofEpochMilli(it))) } ?: JsonNull)
            put("known", JsonObject(known.mapValues { (_, k) -> buildJsonObject { put("m", k.mark); put("s", k.score); if (k.leaks != null) put("l", k.leaks) } }))
        }

        companion object {
            fun from(e: JsonElement?): Note {
                val o = e as? JsonObject ?: return EMPTY
                if (o.int("v") != 1) return EMPTY
                val known = (o["known"] as? JsonObject)?.entries?.mapNotNull { (id, v) ->
                    val k = v as? JsonObject ?: return@mapNotNull null
                    id to Known(k.str("m") ?: return@mapNotNull null, k.int("s") ?: return@mapNotNull null, k.int("l"))
                }?.toMap() ?: emptyMap()
                return Note(parseInstant(o.str("at"))?.toEpochMilli(), known)
            }
        }
    }

    val EMPTY = Note(null, emptyMap())

    private const val DAY = 86_400_000L
    private const val OLD = 365 * DAY

    private fun watched(i: Item) = i.body.kind == "login" && !i.body.password.isNullOrEmpty() && !i.deleted && !i.body.archived
    private fun changedAt(i: Item): String = i.body.str("passwordChangedAt") ?: i.body.text("createdAt")
    /** Which password a note is about, without saying anything about the password itself. */
    private fun mark(i: Item): String = "${changedAt(i)}/${i.body.password!!.length}"

    fun due(note: Note, now: Long = System.currentTimeMillis()): Boolean = note.at == null || now - note.at >= DAY

    /** Look at whatever isn't known yet, and once a day ask again about leaks. `range` null: the
     *  server's leak check is off. `reached` is false when it couldn't be asked. */
    class Result(val note: Note, val reached: Boolean)

    fun run(items: Collection<Item>, note: Note, range: ((String) -> String)?, full: Boolean = false, now: Long = System.currentTimeMillis(), onProgress: (Int, Int) -> Unit = { _, _ -> }): Result {
        val logins = items.filter(::watched)
        val again = full || due(note, now)
        val known = HashMap<String, Known>()
        val leaks = HashMap<String, Int>()
        var asked = false
        var failed = false
        logins.forEachIndexed { n, i ->
            val pw = i.body.password!!
            val m = mark(i)
            val before = note.known[i.id]?.takeIf { it.mark == m }
            val s = before?.score ?: StrengthCheck.check(pw, listOf(i.body.username ?: "", i.body.title)).score
            var l = before?.leaks
            if (range != null && !failed && (again || l == null)) {
                try {
                    l = leaks.getOrPut(pw) { Health.breachCount(pw, range) }
                    asked = true
                } catch (_: ApiError) {
                    failed = true
                } catch (_: OfflineError) {
                    // Not reachable: what was known stays, and it's due again next time.
                    failed = true
                }
            }
            known[i.id] = Known(m, s, l)
            onProgress(n + 1, logins.size)
        }
        val complete = again && !failed && (asked || range == null || logins.isEmpty())
        return Result(Note(if (complete) now else note.at, known), !failed)
    }

    /** What to change, worst first. Which are used twice, and which are old, is always as it is now. */
    fun toChange(items: Collection<Item>, note: Note, now: Long = System.currentTimeMillis()): List<Finding> {
        val logins = items.filter(::watched)
        val same = logins.groupingBy { it.body.password!! }.eachCount()
        val out = ArrayList<Finding>()
        for (i in logins) {
            val k = note.known[i.id]?.takeIf { it.mark == mark(i) }
            val others = same.getValue(i.body.password!!) - 1
            val at = parseInstant(changedAt(i))?.toEpochMilli()
            if ((k?.leaks ?: 0) > 0) out += Finding(i, Reason.Leaked, times = k!!.leaks!!)
            else if (k != null && k.score <= 1) out += Finding(i, Reason.Easy)
            else if (others > 0) out += Finding(i, Reason.Reused, others = others)
            else if (at != null && now - at > OLD) out += Finding(i, Reason.Old)
        }
        return out.sortedWith(compareBy({ it.reason.ordinal }, { -it.times }, { -it.others }, { changedAt(it.item) }))
    }

    fun reasonText(f: Finding, now: Long = System.currentTimeMillis()): String = when (f.reason) {
        Reason.Leaked -> "Seen in a leak, so strangers may have it"
        Reason.Easy -> "Easy to guess"
        Reason.Reused -> if (f.others == 1) "The same password as one other" else "The same password as ${f.others} others"
        Reason.Old -> {
            val years = parseInstant(changedAt(f.item))?.let { (now - it.toEpochMilli()) / OLD } ?: 1
            if (years <= 1) "Older than a year" else "$years years old"
        }
    }

    /** Counts only, for the Today page of whoever turned that on. */
    fun counts(list: List<Finding>) = CoarseCounts(list.count { it.reason == Reason.Easy }, list.count { it.reason == Reason.Reused }, list.count { it.reason == Reason.Leaked }, list.count { it.reason == Reason.Old })

    class Better(val codes: List<Pair<Item, String?>>, val passkeys: List<Item>, val http: List<Item>)

    private val AT_HOME = Regex("^http://(localhost|127\\.|192\\.168\\.|10\\.|172\\.(1[6-9]|2\\d|3[01])\\.|\\[?::1|[^/.:]+(?:[/:]|$)|[^/:]+\\.(?:local|lan|home|internal)(?:[/:]|$))", RegexOption.IGNORE_CASE)

    /** Nice to have, and never a fault: where a one-time code or a passkey would work too, and
     *  saved addresses without a lock on the line. */
    fun better(items: Collection<Item>, dir: SiteDirectory): Better {
        val codes = ArrayList<Pair<Item, String?>>()
        val passkeys = ArrayList<Item>()
        val http = ArrayList<Item>()
        for (i in items.filter(::watched)) {
            val b = i.body
            if (b.urls.any { it.url.startsWith("http://") && !AT_HOME.containsMatchIn(it.url) }) http += i
            val host = b.urls.firstOrNull()?.url?.let { Match.hostOf(it) } ?: continue
            val base = Match.baseDomain(host) ?: host
            if (b.passkeys.isEmpty() && base in dir.passkeys) passkeys += i
            else if (b.totp == null && Health.supports2fa(host, dir.twofa)) codes += i to (dir.twofa[base] ?: dir.twofa[host])
        }
        return Better(codes, passkeys, http)
    }
}
