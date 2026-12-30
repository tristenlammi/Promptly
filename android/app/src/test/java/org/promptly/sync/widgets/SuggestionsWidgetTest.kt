package org.promptly.sync.widgets

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.emptyPreferences
import androidx.glance.appwidget.testing.unit.GlanceAppWidgetUnitTest
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.testing.unit.hasContentDescription
import androidx.glance.testing.unit.hasText
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.app.SuiteLauncher
import org.promptly.sync.Refused
import org.promptly.sync.Unlinked
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

/** The Suggestions widget: how many fit, what a press does to the list, Undo, no signal,
 *  the server saying no, and the words. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SuggestionsWidgetTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val clock = Clock(ZoneId.systemDefault(), false, Locale.UK)
    private val today: LocalDate = LocalDate.now()
    private val now = System.currentTimeMillis()
    private val later = now + SuggestLogic.SAID_MS + 1

    private fun item(id: String, title: String = "Thing $id", kind: String = "event", days: Long = 2, more: JSONObject.() -> Unit = {}) = JSONObject()
        .put("id", id).put("kind", kind).put("title", title).put("day", "${today.plusDays(days)}").put("end", "${today.plusDays(days)}")
        .put("time", "").put("note", "").put("from", "Kate").put("about", "mail").put("url", "/mail?open=a/$id").apply(more)

    private fun section(vararg items: JSONObject, more: Int = 0) = JSONObject().put("state", "ok").put("day", "$today").put("items", JSONArray(items.toList())).put("more", more)
    private fun answer(vararg items: JSONObject, more: Int = 0) = JSONObject().put("suggestions", section(*items, more = more))

    private fun rows(s: WidgetState = WidgetStore.state.value, at: Long = now) = SuggestLogic.rows(HubStore.state.value.section("suggestions")!!, s, at, today, clock)
    private fun ids(at: Long = later) = rows(at = at).map { it.id }

    /** The server: what it lists, what it was asked, and what it says no to. */
    private class Fake(var list: JSONObject) : WidgetBackend {
        val sent = mutableListOf<Pair<String, String>>()
        val clientIds = mutableListOf<String>()
        var fail: (Op) -> Exception? = { null }
        var whileSending: (Op) -> Unit = {}
        var answer: JSONObject = JSONObject().put("ok", true).put("undo", true)
        var glanceFails = false
        override fun snapshot(want: List<String>, days: Int, someday: Boolean, etags: Map<String, String>, noteIds: List<String>) = JSONObject()
        override fun glance(want: List<String>): JSONObject = if (glanceFails) throw IOException("no signal") else list
        override fun send(op: Op): JSONObject {
            clientIds += op.id
            whileSending(op)
            fail(op)?.let { throw it }
            sent += op.body.getString("id") to op.body.getString("do")
            return answer
        }
    }

    private suspend fun sync(api: Fake, at: Long = later) = SyncLogic.run(ctx, api, emptyList(), at, hub = listOf("suggestions"))

    @Before
    fun clean() = runBlocking {
        WidgetStore.wipe(ctx)
        HubStore.wipe(ctx)
        WidgetsOff.set(ctx, false)
        HubStore.save(ctx, answer(item("a"), item("b", days = 3), item("c", days = 4), more = 2), now, null)
    }

    // ------------------------------------------------------------------ words

    @Test
    fun when_it_is_and_how_promptly_knows() {
        val friday = LocalDate.of(2027, 1, 1)
        fun said(j: String) = SuggestWords.because(JSONObject(j), LocalDate.of(2026, 12, 30), clock)
        assertEquals("Friday, 7:00 pm, from Kate's email", said("""{"kind": "event", "day": "$friday", "end": "$friday", "time": "19:00", "from": "Kate", "about": "mail"}"""))
        assertEquals("Due tomorrow, ${'$'}84.20, from City Water's email", said("""{"kind": "task", "day": "2026-12-31", "end": "2026-12-31", "time": "", "note": "${'$'}84.20", "from": "City Water", "about": "mail"}"""))
        assertEquals("Due today, birthday", said("""{"kind": "task", "day": "2026-12-30", "end": "2026-12-30", "from": "Sam", "about": "birthday"}"""))
        assertEquals("Fri 15 Jan, 2 nights, from an email", said("""{"kind": "event", "day": "2027-01-15", "end": "2027-01-17", "note": "kept for the event itself", "from": "", "about": "mail"}"""))
        assertEquals("Tomorrow, 1 night, from an email", said("""{"kind": "event", "day": "2026-12-31", "end": "2027-01-01"}"""))
    }

    @Test
    fun how_promptly_knows_goes_where_theres_no_room_for_it() {
        val r = SuggestRow("a", "Dinner", "Tomorrow, 7:00 pm, from Kate's email", false, "/mail", short = "Tomorrow, 7:00 pm")
        assertEquals(r.why, SuggestPlan.says(r, 260f, 1, 1f))
        assertEquals(r.short, SuggestPlan.says(r, 150f, 1, 1f))
        assertEquals(r.why, SuggestPlan.says(r, 150f, 2, 1f))
        assertEquals("Tomorrow", SuggestWords.because(item("a", days = 1), today, clock, short = true))
    }

    @Test
    fun a_no_says_why_in_plain_words() {
        assertEquals("Couldn't add “Dinner”. That suggestion isn't there any more.", SuggestWords.refused("accept", "Dinner", "That suggestion isn't there any more."))
        assertEquals("Couldn't put “Dinner” away. Try again.", SuggestWords.refused("dismiss", "Dinner", null))
        assertEquals("Couldn't undo “Dinner”. Try again.", SuggestWords.refused("undo", "Dinner", "The server refused it (422)."))
        assertEquals("Couldn't put it away. Try again.", SuggestWords.here(SuggestWords.refused("dismiss", "Say “hi” to Sam", null)))
    }

    // ------------------------------------------------------------------ how many fit

    private fun plan(w: Int, h: Int, n: Int = 5, total: Int = n, scale: Float = 1f, title: String = "Pay the water bill"): SuggestPlan? {
        val size = DpSize(w.dp, h.dp)
        val s = Space(w - 2 * Fit.side(size), h - 2 * Fit.top(size), scale)
        return SuggestPlan.of(s, (1..n).map { SuggestRow("$it", title, "Due Friday, from City Water's email", it % 2 == 0, "/mail") }, total, 0f)
    }

    @Test
    fun one_when_small_and_five_when_tall() {
        assertEquals("4x1", 1, plan(330, 90)!!.n)
        assertEquals("4x2", 2, plan(330, 190)!!.n)
        assertEquals("4x3", 4, plan(330, 280)!!.n)
        assertEquals("4x4", 5, plan(330, 370)!!.n)
        assertEquals("4x5", 5, plan(330, 460)!!.n)
        assertEquals("never more than five", 5, plan(600, 900, n = 9)!!.n)
        assertEquals("2x2", 1, plan(170, 170)!!.n)
        assertEquals("3x1", 1, plan(245, 90)!!.n)
        assertEquals("3x3", 2, plan(245, 280)!!.n)
    }

    @Test
    fun narrow_has_the_buttons_under_the_words() {
        assertTrue(plan(330, 280)!!.let { it.beside && it.keys == SuggestPlan.Keys.PILL })
        assertTrue(plan(245, 280)!!.let { !it.beside && it.keys == SuggestPlan.Keys.WORDS })
        assertTrue(plan(170, 170)!!.let { !it.beside && it.keys == SuggestPlan.Keys.PILL && !it.titled })
        assertTrue(plan(245, 90)!!.let { it.beside && it.keys == SuggestPlan.Keys.ROUND })
    }

    @Test
    fun too_small_for_its_buttons_is_a_number() {
        assertNull(plan(72, 72))
        assertNull(plan(160, 72))
        shown(answer(item("a"), item("b"), more = 3), DpSize(72.dp, 72.dp)) { onNode(hasText("5")).assertExists() }
    }

    @Test
    fun everything_drawn_fits_at_every_size_and_text() {
        for (scale in listOf(1f, 1.3f, 1.5f, 2f)) for (w in 50..620 step 15) for (h in 50..900 step 15) for (n in 1..6) {
            val p = plan(w, h, n, n + 2, scale, "A rather long name for something to go to") ?: continue
            val size = DpSize(w.dp, h.dp)
            val s = Space(w - 2 * Fit.side(size), h - 2 * Fit.top(size), scale)
            val used = p.heights.sum() + (if (p.titled) s.title else 0f) + if (p.moreLine && !s.strip) Fit.more(scale) else 0f
            assertTrue("$w x $h, $n, text $scale: $used of ${s.h}", used <= s.h + 6.5f)
            assertTrue("$w x $h: buttons", s.w >= SuggestPlan.KEY * 2 && p.heights.all { it >= SuggestPlan.KEY })
        }
    }

    @Test
    fun why_it_went_wrong_has_a_line_more_than_the_others() {
        fun row(id: String, wrong: Boolean) = SuggestRow(id, "Dinner", if (wrong) "Couldn't add it. Your calendar can't be changed right now." else "Tomorrow", false, "/mail", wrong = wrong)
        val s = Space(302f, 252f, 1f)
        val p = SuggestPlan.of(s, List(4) { row("$it", it == 1) }, 4, 0f)!!
        assertEquals(p.why + 1, SuggestPlan.under(row("x", true), p.why))
        assertEquals(p.why, SuggestPlan.under(row("x", false), p.why))
        assertTrue(p.heights[1] >= p.heights[0])
    }

    @Test
    fun the_ones_under_an_answered_one_stay_where_they_are() {
        val sec = section(item("a", "Dinner with everyone at Kate's place"), item("b", "Pay the bill", "task"), item("c"))
        for (size in listOf(DpSize(330.dp, 190.dp), DpSize(330.dp, 460.dp), DpSize(245.dp, 280.dp))) {
            val s = Space(size.width.value - 2 * Fit.side(size), size.height.value - 2 * Fit.top(size), 1f)
            fun heights(state: WidgetState) = SuggestPlan.of(s, SuggestLogic.rows(sec, state, now, today, clock), 3, 0f)!!.heights
            for (what in listOf("accept", "dismiss")) assertEquals("$size", heights(WidgetState()), heights(SuggestLogic.press(WidgetState(), sec, "a", what, now)))
        }
    }

    // ------------------------------------------------------------------ what a press does

    @Test
    fun a_press_takes_it_away_and_the_next_comes_up() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        // For a moment what was done stands in its place.
        assertEquals(listOf("a", "b", "c"), ids(now + 100))
        assertEquals("Added to your calendar", rows(at = now + 100).first().said)
        assertTrue(rows(at = now + 100).first().undo)
        assertEquals(listOf("b", "c"), ids())
        val op = WidgetStore.state.value.ops.single()
        assertEquals("accept", op.body.getString("do"))
        assertTrue(File(ctx.filesDir, "widgets/outbox.json").readText().contains(op.id))
    }

    @Test
    fun what_was_done_is_said_by_kind() {
        assertEquals("Added to your calendar", SuggestWords.done("accept", task = false))
        assertEquals("Added to Tasks", SuggestWords.done("accept", task = true))
        assertEquals("Put away", SuggestWords.done("dismiss", task = true))
    }

    @Test
    fun nothing_moves_while_youre_going_down_the_list() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "b", "dismiss", now)
        WidgetStore.answerSuggestion(ctx, "a", "accept", now + 4_000)
        // The first one's moment is over, but the last press is what counts.
        assertEquals(listOf("a", "b", "c"), ids(now + 6_000))
        assertEquals(listOf("Added to your calendar", "Put away", null), rows(at = now + 6_000).map { it.said })
        assertEquals(listOf("c"), ids(now + 4_000 + SuggestLogic.SAID_MS))
        // One from a while before isn't brought back by a new press.
        WidgetStore.answerSuggestion(ctx, "c", "dismiss", now + 60_000)
        assertEquals(listOf("c"), ids(now + 60_100))
    }

    @Test
    fun pressed_twice_or_on_both_buttons_is_one_press() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        WidgetStore.answerSuggestion(ctx, "a", "accept", now + 50)
        WidgetStore.answerSuggestion(ctx, "a", "dismiss", now + 90)
        assertEquals(listOf("accept"), WidgetStore.state.value.ops.map { it.body.getString("do") })
        // Sent already, with an old drawing still on the screen.
        sync(Fake(answer(item("b"))).apply { glanceFails = true }, now + 100)
        WidgetStore.answerSuggestion(ctx, "a", "accept", now + 200)
        assertTrue(WidgetStore.state.value.ops.isEmpty())
    }

    @Test
    fun undo_before_it_went_sends_nothing() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "b", "dismiss", now)
        WidgetStore.undoSuggestion(ctx, "b", now + 1_000)
        assertEquals(listOf("a", "b", "c"), ids(now + 1_100))
        val api = Fake(answer(item("a"), item("b", days = 3), item("c", days = 4)))
        assertEquals(SyncLogic.Outcome.OK, sync(api))
        assertTrue(api.sent.isEmpty())
        // And it can be answered again after.
        WidgetStore.answerSuggestion(ctx, "b", "accept", now + 2_000)
        assertEquals(1, WidgetStore.state.value.ops.size)
    }

    @Test
    fun undo_after_it_went_asks_the_server_and_shows_it_at_once() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "b", "accept", now)
        val api = Fake(answer(item("a"), item("c", days = 4)))
        sync(api, now + 1_000)
        // Its Undo is still there, in the same place, though the server's list has moved on.
        assertEquals(listOf("a", "b", "c"), ids(now + 2_000))
        WidgetStore.undoSuggestion(ctx, "b", now + 2_500)
        assertEquals(listOf("a", "b", "c"), ids(now + 2_600))
        assertNull(rows(at = now + 2_600)[1].said)
        // Sent, but the refresh after it fails: still there.
        api.glanceFails = true
        sync(api)
        assertEquals(listOf("b" to "accept", "b" to "undo"), api.sent)
        assertTrue(WidgetStore.state.value.ops.isEmpty())
        assertEquals(listOf("a", "b", "c"), ids())
    }

    @Test
    fun undo_while_its_on_its_way_is_undone_after() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        val api = Fake(answer(item("b", days = 3)))
        api.whileSending = { op -> if (op.body.getString("do") == "accept") runBlocking { WidgetStore.undoSuggestion(ctx, "a", now + 500) } }
        sync(api)
        assertEquals("the refresh came without it", listOf("a", "b"), ids())
        sync(api.apply { list = answer(item("a"), item("b", days = 3)) })
        assertEquals(listOf("a" to "accept", "a" to "undo"), api.sent)
        assertEquals(listOf("a", "b"), ids())
        assertTrue(WidgetStore.state.value.let { it.ops.isEmpty() && it.undone.isEmpty() })
    }

    @Test
    fun one_taken_back_while_the_one_before_it_goes_isnt_sent() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        WidgetStore.answerSuggestion(ctx, "b", "accept", now + 100)
        val api = Fake(answer(item("b", days = 3), item("c", days = 4)))
        api.whileSending = { runBlocking { WidgetStore.undoSuggestion(ctx, "b", now + 500) } }
        sync(api)
        assertEquals(listOf("a" to "accept"), api.sent)
        assertEquals(listOf("b", "c"), ids())
    }

    @Test
    fun nothing_to_undo_when_the_server_cant() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        sync(Fake(answer(item("b"))).apply { answer = JSONObject().put("ok", true).put("undo", false) }, now + 500)
        assertFalse(rows(at = now + 600).first().undo)
        // Added already on another phone: that's what was wanted, and it can be undone.
        WidgetStore.answerSuggestion(ctx, "b", "accept", now + 700)
        sync(Fake(answer()).apply { answer = JSONObject().put("ok", true).put("result", "already") }, now + 800)
        assertTrue(rows(at = now + 900).first { it.id == "b" }.undo)
    }

    @Test
    fun with_no_signal_it_waits_and_goes_once_with_the_same_id() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        WidgetStore.answerSuggestion(ctx, "b", "dismiss", now)
        val api = Fake(answer(item("c", days = 4))).apply { fail = { IOException("no signal") } }
        assertEquals(SyncLogic.Outcome.RETRY, sync(api))
        assertEquals("the list is right without a signal", listOf("c"), ids())
        api.fail = { null }
        assertEquals(SyncLogic.Outcome.OK, sync(api))
        assertEquals(listOf("a" to "accept", "b" to "dismiss"), api.sent)
        assertEquals("the same client_id each time", api.clientIds[0], api.clientIds[1])
        assertEquals(listOf("c"), ids())
    }

    @Test
    fun the_server_says_no_and_it_comes_back_saying_why() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        val list = answer(item("a", "Dinner"), item("b", days = 3))
        sync(Fake(list).apply { fail = { Refused(422, "Your calendar is full.") } })
        val row = rows(at = later).first()
        assertEquals("a", row.id)
        assertEquals("Couldn't add it. Your calendar is full.", row.why)
        assertTrue(row.wrong && row.said == null)
        // Pressing again starts afresh.
        WidgetStore.answerSuggestion(ctx, "a", "accept", later)
        assertTrue(WidgetStore.state.value.notices.isEmpty())
    }

    @Test
    fun one_thats_gone_since_says_so_once() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        sync(Fake(answer(item("b", days = 3))).apply { fail = { Refused(404, "That suggestion isn't there any more.") } })
        assertEquals(listOf("Couldn't add “Thing a”. That suggestion isn't there any more.", "Thing b"), rows(at = later).map { it.title })
        WidgetStore.dismiss(ctx, rows(at = later).first().notice!!)
        assertEquals(listOf("b"), ids())
    }

    @Test
    fun days_that_have_passed_go_without_a_signal() = runBlocking {
        HubStore.save(ctx, answer(item("old", days = -1), item("a", days = 0)), now, null)
        assertEquals(listOf("a"), ids())
        WidgetStore.answerSuggestion(ctx, "a", "dismiss", now)
        assertEquals("in its own place", 0, WidgetStore.state.value.said.single().place)
    }

    @Test
    fun a_removed_phone_keeps_nothing_and_sends_nothing_for_the_next_account() = runBlocking {
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        val api = Fake(answer()).apply { fail = { Unlinked() } }
        assertEquals(SyncLogic.Outcome.REMOVED, sync(api))
        assertNull(HubStore.state.value.section("suggestions"))
        assertTrue(WidgetStore.state.value.let { it.ops.isEmpty() && it.said.isEmpty() && it.undone.isEmpty() })
        // Unlinked while a change was on its way: its answer brings nothing back.
        HubStore.save(ctx, answer(item("a")), now, null)
        WidgetStore.answerSuggestion(ctx, "a", "accept", now)
        sync(Fake(answer()).apply { whileSending = { runBlocking { WidgetStore.wipe(ctx); HubStore.wipe(ctx) } } })
        assertTrue(WidgetStore.state.value.let { it.ops.isEmpty() && it.said.isEmpty() })
    }

    // ------------------------------------------------------------------ drawn

    private fun shown(answer: JSONObject, size: DpSize = DpSize(330.dp, 280.dp), state: WidgetState = WidgetState(), fetched: Long = now, look: GlanceAppWidgetUnitTest.() -> Unit) = runGlanceAppWidgetUnitTest {
        setContext(ctx)
        setAppWidgetSize(size)
        provideComposable { CompositionLocalProvider(LocalWidgetId provides 7, LocalWidgetState provides state) { SuggestionsWidget().Body(HubState(answer, fetched, null, 1), emptyPreferences(), now) } }
        look()
    }

    @Test
    fun shows_each_with_its_two_buttons_and_how_many_more() = shown(
        answer(item("a", "Dinner at Kate's"), item("b", "Pay the water bill", "task"), item("c", "Swimming"), more = 2),
    ) {
        onNode(hasText("Suggestions")).assertExists()
        onNode(hasContentDescription("Add to calendar: Dinner at Kate's")).assertExists()
        onNode(hasContentDescription("Remind me: Pay the water bill")).assertExists()
        onNode(hasContentDescription("No thanks: Pay the water bill")).assertExists()
        onNode(hasText("2 more")).assertExists()
    }

    @Test
    fun a_row_shows_one_and_how_many_more() = shown(answer(item("a", "Dinner"), item("b", "Swimming")), DpSize(330.dp, 90.dp)) {
        onNode(hasText("Dinner")).assertExists()
        onNode(hasText("Swimming")).assertDoesNotExist()
        onNode(hasText("1 more")).assertExists()
    }

    @Test
    fun just_answered_has_undo_in_its_place() {
        val a = answer(item("a", "Dinner"), item("b", "Swimming"))
        shown(a, state = SuggestLogic.press(WidgetState(), a.getJSONObject("suggestions"), "a", "accept", now)) {
            onNode(hasText("Added to your calendar")).assertExists()
            onNode(hasContentDescription("Undo: Dinner")).assertExists()
            onNode(hasContentDescription("No thanks: Dinner")).assertDoesNotExist()
            onNode(hasContentDescription("No thanks: Swimming")).assertExists()
        }
    }

    @Test fun nothing_new() = shown(answer()) { onNode(hasText("Nothing new")).assertExists() }

    @Test fun turned_off() = shown(JSONObject().put("suggestions", JSONObject().put("state", "off"))) { onNode(hasText("Turn on Suggestions in Promptly")).assertExists() }

    @Test fun before_the_first_answer() = shown(JSONObject(), fetched = 0) { onNode(hasText("Getting your suggestions…")).assertExists() }

    // ------------------------------------------------------------------ its place among the others

    @Test
    fun it_is_registered_and_asks_only_for_its_own_section() {
        val kind = Widgets.ALL.single { it.receiver == SuggestionsWidgetReceiver::class.java }
        assertEquals(listOf("suggestions"), kind.hub)
        assertTrue(kind.needs.isEmpty())
        val info = ctx.packageManager.getReceiverInfo(ComponentName(ctx, SuggestionsWidgetReceiver::class.java), PackageManager.GET_META_DATA)
        assertTrue(info.exported && info.metaData.containsKey("android.appwidget.provider"))
        assertEquals("what's drawn in the picker is made up", 7, Samples.hub().section("suggestions")!!.getJSONArray("items").length())
    }

    @Test
    fun a_tap_on_the_words_opens_what_its_about() {
        assertEquals(Open.MAIL, SuggestionsWidget.launcher("/mail?open=a/b"))
        assertEquals(Open.CONTACTS, SuggestionsWidget.launcher("/apps/contacts/f?c=1"))
        assertEquals(Open.PROMPTLY, SuggestionsWidget.launcher("/today"))
        assertTrue("P Contacts is an app this has", org.promptly.app.Apps.ALL.any { it[2] == Open.CONTACTS })
        assertEquals("/apps/contacts/f?c=1", SuiteLauncher.safePath("/apps/contacts/f?c=1"))
    }
}
