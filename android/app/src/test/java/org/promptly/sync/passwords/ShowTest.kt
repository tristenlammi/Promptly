package org.promptly.sync.passwords

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.promptly.sync.passwords.core.CheckUp
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.OfflineError
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Sites
import org.promptly.sync.passwords.core.StrengthCheck
import org.promptly.sync.passwords.core.Uses
import org.promptly.sync.passwords.core.newBody
import java.io.File

/** Held to the web vault's own answers (show.cases.json), so a login looks and sorts the same. */
class ShowTest {
    init {
        Fixtures.setup()
    }

    private val cases = Json.parseToJsonElement(File(Fixtures.core, "show.cases.json").readText()).jsonObject
    private fun each(k: String) = cases.getValue(k).jsonArray.map { it.jsonObject }
    private fun JsonObject.s(k: String) = getValue(k).jsonPrimitive.contentOrNull
    private fun JsonObject.list(k: String) = getValue(k).jsonArray.map { it.jsonPrimitive.content }
    private fun item(body: ItemBody, id: String = "i") = Item(id, "v", 1, false, "2026-01-01T00:00:00Z", body)
    private fun login(title: String, password: String = "", id: String = title) = item(newBody("login", title).withText("password", password), id)

    @Test fun lettersAndColours() {
        for (c in each("names")) {
            assertEquals(c.s("name"), c.s("hue")!!.toInt(), Show.hueOf(c.s("name")!!))
            assertEquals(c.s("letter"), Show.letterOf(c.s("name")!!))
        }
    }

    @Test fun whatAnEntryShowsAndCopies() {
        for (c in each("entries")) {
            val i = item(ItemBody(LinkedHashMap(c.getValue("body").jsonObject)))
            val lines = Show.linesOf(i).map { l -> JsonArray(listOf(l.id, l.label, l.value, if (l.secret) "secret" else if (l.code) "code" else "").map { JsonPrimitive(it) }) }
            assertEquals(i.body.title, c.getValue("lines"), JsonArray(lines))
            assertEquals(i.body.title, c.list("fillOnly"), Show.linesOf(i, true).map { it.id })
            val main = Show.mainLine(i)
            assertEquals(i.body.title, c.s("main"), main?.id)
            assertEquals(i.body.title, c.getValue("next").let { if (it is JsonNull) null else it.jsonPrimitive.content }, main?.let { Show.nextLine(i, it.id)?.id })
            assertEquals(i.body.title, c.s("second"), Show.secondLine(i, "Kind").replace(Regex("^Until .*"), "Until"))
        }
    }

    @Test fun whatATypedNameBecomes() {
        for (c in each("typed")) {
            val from = Sites.from(c.s("text")!!)
            assertEquals(c.s("text"), c.s("title") to c.s("url"), from.title to from.url)
            assertEquals(c.s("text"), c.list("suggests"), Sites.suggest(c.s("text")!!).map { it.host })
        }
        for (c in each("usual")) assertEquals(c.s("is"), Sites.usualName(c.list("names")))
    }

    @Test fun theListOfSitesIsTheWebs() {
        val ts = File(Fixtures.core, "sites.ts").readText().replace("\r\n", "\n")
        val list = ts.substringAfter("LIST = `").substringBefore("`").trim()
        assertEquals(list.split('|', '\n').size, Sites.all.size)
        assertEquals(list.split('|', '\n').map { it.substringAfterLast(' ') }, Sites.all.map { it.host })
    }

    @Test fun findingAndTheRest() {
        for (c in each("find")) assertEquals(c.list("best"), Show.ranked(c.list("titles").mapIndexed { n, t -> login(t, id = "$n") }, c.s("query")!!, emptyMap()).map { it.body.title })
        for (c in each("fours")) assertEquals(c.s("is"), Show.inFours(c.s("n")!!))
        for (c in each("lists")) assertEquals(c.s("is"), Show.andList(c.list("names")))
    }

    @Test fun oftenUsedFadesAndOnceIsntOften() {
        val now = 1_780_000_000_000L
        val day = 86_400_000L
        val a = login("A", id = "a")
        val b = item(newBody("login", "B").withFlag("favorite", true), "b")
        var uses = Uses.used(emptyMap(), "a", now)
        assertTrue(Uses.often(listOf(a), uses, 6, now).isEmpty())
        uses = Uses.used(uses, "a", now)
        assertEquals(listOf("a"), Uses.often(listOf(a), uses, 6, now).map { it.id })
        assertEquals(1.0, Uses.worth(uses["a"], now + 28 * day), 0.001)
        assertEquals(listOf("b", "a"), Uses.often(listOf(a, b), uses, 6, now).map { it.id })
        assertEquals(listOf("b"), Uses.often(listOf(a, b), uses, 1, now).map { it.id })
        assertEquals(uses, Uses.from(Uses.toJson(uses)))
        assertEquals(setOf("z"), Uses.moved(uses, "a", "z").keys)
    }

    // ---- The check-up ----

    private val now = 1_780_000_000_000L

    @Test fun eachLoginOnceWorstFirst() {
        val list = listOf(login("Fine", "kX9!vQ2#mL7pR4zQ"), login("Easy", "summer12"), login("Twice A", "tR8\$wN3@bF6yH1cE"), login("Twice B", "tR8\$wN3@bF6yH1cE"), login("Leaked", "password"), login("No password"))
        val leaked = "5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8"
        val r = CheckUp.run(list, CheckUp.EMPTY, { p -> if (leaked.startsWith(p)) leaked.substring(5) + ":37" else "" }, now = now)
        assertTrue(r.reached)
        val found = CheckUp.toChange(list, r.note, now)
        assertEquals("Leaked", found.first().item.body.title)
        assertEquals(CheckUp.Reason.Leaked, found.first().reason)
        assertEquals("One line a login, whatever's wrong with it", found.size, found.map { it.item.id }.toSet().size)
        assertEquals(setOf("Leaked", "Easy", "Twice A", "Twice B"), found.map { it.item.body.title }.toSet())
        assertFalse(CheckUp.due(r.note, now))
        assertTrue(CheckUp.due(r.note, now + 86_400_000L))
        // Kept without the password in it, and it comes back as it was.
        val kept = r.note.toJson().toString()
        assertFalse("summer12" in kept)
        assertEquals(found.map { it.item.id }, CheckUp.toChange(list, CheckUp.Note.from(Json.parseToJsonElement(kept)), now).map { it.item.id })
    }

    @Test fun offlineSaysSoAndIsDueAgain() {
        val list = listOf(login("A", "password"))
        val r = CheckUp.run(list, CheckUp.EMPTY, { throw OfflineError() }, now = now)
        assertFalse(r.reached)
        assertNull(r.note.at)
        assertTrue(CheckUp.due(r.note, now))
    }

    @Test fun theRuleForAVaultPassword() {
        for (bad in listOf("aaaaaaaaaa", "Xk9!vQ2#", "password12", "qwertyuiop", "1234567890")) assertTrue(bad, StrengthCheck.vaultPassword(bad) != null)
        assertNull(StrengthCheck.vaultPassword("four plain unrelated kettles"))
    }
}
