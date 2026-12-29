// What one entry has to show and to copy, in one place: the list, the opened entry and the wallet
// all go by this. The Kotlin twin of show.ts, uses.ts and hue.ts.
package org.promptly.sync.passwords.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
import kotlin.math.pow

/** `secret`: dots until asked for, and cleared from the clipboard after a while. `code`: worked
 *  out from the clock. `long`: several lines. `still`: nothing anyone would paste somewhere. */
data class Line(val id: String, val label: String, val value: String, val secret: Boolean = false, val code: Boolean = false, val long: Boolean = false, val still: Boolean = false)

object Show {
    private val PLAIN = listOf(
        Line("username", "Username", ""), Line("password", "Password", "", secret = true),
        Line("cardNumber", "Number", "", secret = true), Line("cardCvv", "Security code", "", secret = true),
        Line("cardholder", "Name on card", ""), Line("cardBrand", "Brand", "", still = true),
        Line("documentNumber", "Number", "", secret = true), Line("documentType", "Type", "", still = true),
        Line("email", "Email", ""), Line("phone", "Phone", ""), Line("company", "Company", ""),
        Line("ssid", "Network", ""), Line("wifiPassword", "Password", "", secret = true),
        Line("bankName", "Bank", ""), Line("accountName", "Account name", ""), Line("accountNumber", "Account number", "", secret = true),
        Line("routingNumber", "BSB or routing number", ""), Line("iban", "IBAN", "", secret = true), Line("swift", "SWIFT", ""),
        Line("apiKey", "Key", "", secret = true), Line("apiSecret", "Secret", "", secret = true),
        Line("sshPublic", "Public key", "", long = true), Line("sshPrivate", "Private key", "", secret = true, long = true), Line("sshFingerprint", "Fingerprint", ""),
    )

    private fun words(vararg parts: String?) = parts.mapNotNull { it?.trim()?.ifEmpty { null } }.joinToString(" ")

    /** Everything filled in, in the order it's wanted. `fillOnly`: a vault that lets this person
     *  fill but not see, so nothing secret is among it. */
    fun linesOf(item: Item, fillOnly: Boolean = false): List<Line> {
        val b = item.body
        val out = ArrayList<Line>()
        words(b.str("firstName"), b.str("middleName"), b.str("lastName")).ifEmpty { null }?.let { out += Line("name", "Name", it) }
        for (l in PLAIN) {
            b.str(l.id)?.ifEmpty { null }?.let { out += l.copy(value = it) }
            if (l.id == "password" && !b.totp?.secret.isNullOrEmpty()) out += Line("code", "One-time code", "", secret = true, code = true)
            if (l.id == "cardNumber" && (b.text("cardExpMonth").isNotEmpty() || b.text("cardExpYear").isNotEmpty())) {
                out += Line("expires", "Expires", b.text("cardExpMonth").padStart(2, '0') + "/" + b.text("cardExpYear").takeLast(2))
            }
            if (l.id == "documentNumber") b.str("expiresOn")?.ifEmpty { null }?.let { out += Line("expires", "Runs out", it) }
        }
        val address = listOf(b.str("address1"), b.str("address2"), words(b.str("city"), b.str("state"), b.str("postcode")), b.str("country")).mapNotNull { it?.trim()?.ifEmpty { null } }
        if (address.isNotEmpty()) out += Line("address", "Address", address.joinToString("\n"), long = true)
        b.customFields.forEachIndexed { n, f ->
            if (f.value.isNotEmpty()) out += Line("field$n", f.name.ifEmpty { "Field" }, if (f.type == "boolean") (if (f.value == "true") "Yes" else if (f.value == "false") "No" else f.value) else f.value, secret = f.type == "hidden")
        }
        if (b.kind == "note" && !b.notes.isNullOrEmpty()) out += Line("notes", "Note", b.notes!!, long = true)
        return if (fillOnly) out.filter { !it.secret } else out
    }

    private val MAIN = listOf("password", "wifiPassword", "cardNumber", "documentNumber", "accountNumber", "iban", "apiKey", "sshPrivate", "code", "notes")

    /** What the copy button copies. */
    fun mainLine(item: Item, fillOnly: Boolean = false): Line? {
        val all = linesOf(item, fillOnly)
        return MAIN.firstNotNullOfOrNull { id -> all.firstOrNull { it.id == id } } ?: all.firstOrNull { !it.still }
    }

    private val NEXT = mapOf(
        "username" to listOf("password", "code"), "password" to listOf("code"), "ssid" to listOf("wifiPassword"),
        "cardNumber" to listOf("cardCvv", "expires"), "expires" to listOf("cardCvv"), "accountName" to listOf("accountNumber"),
        "accountNumber" to listOf("routingNumber"), "routingNumber" to listOf("accountNumber"), "apiKey" to listOf("apiSecret"),
    )

    /** Which one is wanted after that one: the code after the password. */
    fun nextLine(item: Item, after: String, fillOnly: Boolean = false): Line? {
        val all = linesOf(item, fillOnly)
        return NEXT[after]?.firstNotNullOfOrNull { id -> all.firstOrNull { it.id == id } }
    }

    /** The soft colour behind an entry's letter. By name, so it's the same on every device and
     *  the server has no part in it. */
    fun hueOf(name: String): Int {
        var h = 2166136261L
        val low = name.lowercase()
        var i = 0
        while (i < low.length) {
            h = ((h xor low[i].code.toLong()) * 16777619L) and 0xFFFFFFFFL
            // By whole characters, as JavaScript walks them.
            i += Character.charCount(low.codePointAt(i))
        }
        return ((h ushr 7) % 6).toInt()
    }

    fun letterOf(name: String): String = name.trim().let { if (it.isEmpty()) "?" else String(Character.toChars(it.codePointAt(0))) }

    fun last4(n: String?): String = (n ?: "").filterNot { it.isWhitespace() }.takeLast(4)

    fun fullDate(day: String): String = runCatching { LocalDate.parse(day).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG)) }.getOrDefault(day)

    fun expiryOf(b: ItemBody): LocalDate? = when (b.kind) {
        "document" -> runCatching { LocalDate.parse(b.text("expiresOn").trim()) }.getOrNull()
        "card" -> {
            val month = b.text("cardExpMonth").trim().toIntOrNull()
            val year = b.text("cardExpYear").trim().toIntOrNull()?.let { if (it < 100) it + 2000 else it }
            if (month == null || month !in 1..12 || year == null || year !in 2000..2200) null else LocalDate.of(year, month, 1).let { it.withDayOfMonth(it.lengthOfMonth()) }
        }
        else -> null
    }

    /** "Runs out in 7 weeks", when that's soon. */
    fun runsOut(b: ItemBody, today: LocalDate = LocalDate.now()): String? {
        val on = expiryOf(b) ?: return null
        val days = ChronoUnit.DAYS.between(today, on)
        return when {
            days > 62 -> null
            days < 0 -> if (days == -1L) "Ran out yesterday" else "Ran out on ${fullDate(on.toString())}"
            days == 0L -> "Runs out today"
            days < 14 -> "Runs out in $days ${if (days == 1L) "day" else "days"}"
            else -> "Runs out in ${Math.round(days / 7.0)} weeks"
        }
    }

    fun siteOf(item: Item): String? = item.body.urls.firstOrNull { it.url.isNotEmpty() && Match.parseAppUrl(it.url) == null }?.let { Match.hostOf(it.url)?.removePrefix("www.") }

    /** The quiet second line. */
    fun secondLine(item: Item, kind: String): String {
        val b = item.body
        runsOut(b)?.let { return it }
        return when {
            b.kind == "card" && b.text("cardNumber").isNotEmpty() -> "Ends in ${last4(b.str("cardNumber"))}"
            b.kind == "document" && b.text("expiresOn").isNotEmpty() -> "Until ${fullDate(b.text("expiresOn"))}"
            b.kind == "document" -> b.text("documentType").takeIf { it.isNotEmpty() && it != b.title } ?: kind
            !b.username.isNullOrEmpty() -> b.username!!
            b.kind == "wifi" && b.text("ssid").isNotEmpty() -> b.text("ssid")
            b.kind == "bank" && b.text("bankName").isNotEmpty() -> b.text("bankName")
            b.text("email").isNotEmpty() -> b.text("email")
            else -> siteOf(item) ?: kind
        }
    }

    enum class Chip(val label: String) { All("All"), Codes("Codes"), Cards("Cards and IDs"), Other("Other") }

    private val CARDS = setOf("card", "document", "identity", "bank")

    fun fits(item: Item, chip: Chip): Boolean = when (chip) {
        Chip.All -> true
        Chip.Codes -> !item.body.totp?.secret.isNullOrEmpty()
        Chip.Cards -> item.body.kind in CARDS
        Chip.Other -> item.body.kind !in CARDS && item.body.kind != "login" && item.body.kind != "totp"
    }

    /** Best first: what the name starts with, then a word in it, then anywhere in it, then the
     *  rest; within those what's used most. */
    fun ranked(found: List<Item>, query: String, uses: Map<String, Uses.Use>, now: Long = System.currentTimeMillis()): List<Item> {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return found
        fun rank(i: Item): Int {
            val t = i.body.title.lowercase()
            return if (t.startsWith(q)) 0 else if (" $q" in t) 1 else if (q in t) 2 else 3
        }
        return found.map { Triple(it, rank(it), Uses.worth(uses[it.id], now)) }.sortedWith(compareBy({ it.second }, { -it.third })).map { it.first }
    }

    /** `4111111111111111` as it stands on a card. */
    fun inFours(n: String): String {
        val plain = n.filterNot { it.isWhitespace() || it == '-' }
        return if (plain.length in 12..19 && plain.all { it.isDigit() }) plain.chunked(4).joinToString(" ") else n
    }

    fun andList(names: List<String>): String = if (names.size < 2) names.joinToString("") else names.dropLast(1).joinToString(", ") + " and " + names.last()
}

/** How often a login is used on this phone, for "Often used". It stays on the phone, sealed
 *  (CRYPTO_SPEC.md section 16): a count that synced would show the server when something's used. */
object Uses {
    /** A count that halves every four weeks, and when it was last brought up to date. */
    data class Use(val n: Double, val at: Long)

    private const val HALF = 28 * 86_400_000.0
    private const val MOST = 500

    fun worth(u: Use?, now: Long): Double = if (u == null) 0.0 else u.n * 2.0.pow(-(now - u.at) / HALF)

    fun used(uses: Map<String, Use>, id: String, now: Long = System.currentTimeMillis()): Map<String, Use> {
        val next = uses + (id to Use(Math.round((worth(uses[id], now) + 1) * 1000) / 1000.0, now))
        if (next.size <= MOST) return next
        return next.entries.sortedByDescending { worth(it.value, now) }.take(MOST).associate { it.key to it.value }
    }

    /** An item went on under another id (it was shared, or taken back). */
    fun moved(uses: Map<String, Use>, from: String, to: String): Map<String, Use> = uses[from]?.let { uses - from + (to to it) } ?: uses

    /** What stands on top: everything kept there on purpose, then what's used most. Used once is
     *  not often. */
    fun often(items: List<Item>, uses: Map<String, Use>, most: Int = 6, now: Long = System.currentTimeMillis()): List<Item> {
        val kept = items.filter { it.body.favorite }
        val rest = items.filter { !it.body.favorite && worth(uses[it.id], now) >= 1.5 }.sortedByDescending { worth(uses[it.id], now) }
        return kept + rest.take(maxOf(0, most - kept.size))
    }

    fun toJson(uses: Map<String, Use>): JsonObject = JsonObject(uses.mapValues { JsonArray(listOf(JsonPrimitive(it.value.n), JsonPrimitive(it.value.at))) })

    fun from(e: JsonElement?): Map<String, Use> = (e as? JsonObject)?.entries?.mapNotNull { (id, v) ->
        val a = (v as? JsonArray)?.map { (it as? JsonPrimitive)?.doubleOrNull }
        if (a == null || a.size != 2 || a[0] == null || a[1] == null) null else id to Use(a[0]!!, a[1]!!.toLong())
    }?.toMap() ?: emptyMap()
}
