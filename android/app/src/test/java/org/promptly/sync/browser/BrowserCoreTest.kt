// The browser's rules that need no phone: addresses, tabs, suggestions, links to other apps,
// names of downloads, site questions and the bookmarks' folders.
package org.promptly.sync.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Answer
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.Asks
import org.promptly.sync.browser.core.Beyond
import org.promptly.sync.browser.core.Handed
import org.promptly.sync.browser.core.Known
import org.promptly.sync.browser.core.Links
import org.promptly.sync.browser.core.Mark
import org.promptly.sync.browser.core.MarkTree
import org.promptly.sync.browser.core.Names
import org.promptly.sync.browser.core.SearchEngine
import org.promptly.sync.browser.core.Suggest
import org.promptly.sync.browser.core.TabBook

class BrowserCoreTest {
    // ---- The switch

    @Test fun `only Promptly's own page says where the switch leads back to`() {
        val key = "k".repeat(43)
        fun said(vararg q: Pair<String, String>, own: String? = key) = Handed.of(own) { n -> q.toMap()[n] }
        assertEquals(Handed(true, true, "/notes/3?x=1"), said("key" to key, "projects" to "1", "side" to "projects", "at" to "/notes/3?x=1"))
        // Another site: no key, a wrong one, a longer one, or this phone has none yet.
        assertNull(said("projects" to "1", "at" to "/logout"))
        assertNull(said("key" to "", "at" to "/logout"))
        assertNull(said("key" to key.dropLast(1), "at" to "/logout"))
        assertNull(said("key" to key + "k", "at" to "/logout"))
        assertNull(said("key" to "", "at" to "/x", own = ""))
        assertNull(said("key" to "null", "at" to "/x", own = null))
        // And even then, a path on your own server only.
        for (bad in listOf("https://example.org", "//example.org", "/\\example.org", "javascript:alert(1)", "/a b", "/a\nb", "", "/" + "a".repeat(2000)))
            assertNull(bad, said("key" to key, "at" to bad)!!.at)
    }

    // ---- Addresses

    @Test fun `what is typed becomes an address or a search`() {
        assertNull(Address.of("  "))
        assertEquals("https://example.org/", Address.of("example.org"))
        assertEquals("https://example.org/a?b=1", Address.of(" example.org/a?b=1 "))
        assertEquals("http://192.168.1.10:8080/", Address.of("192.168.1.10:8080"))
        assertEquals("http://localhost:3000/x", Address.of("localhost:3000/x"))
        assertEquals("http://nas.local/", Address.of("nas.local"))
        assertEquals("http://nas:5000/", Address.of("nas:5000"))
        assertEquals("http://[::1]:8080/", Address.of("[::1]:8080"))
        assertEquals("https://www.google.com/search?q=tomato+soup", Address.of("tomato soup"))
        assertEquals("https://duckduckgo.com/?q=nas", Address.of("nas", SearchEngine.DUCKDUCKGO))
        // Never run, only looked up.
        assertTrue(Address.of("javascript:alert(1)")!!.startsWith("https://www.google.com/search"))
        assertTrue(Address.of("file:///sdcard/x")!!.startsWith("https://www.google.com/search"))
        assertTrue(Address.of("me@example.org")!!.startsWith("https://www.google.com/search"))
    }

    @Test fun `a search shows its words again`() {
        for (e in SearchEngine.entries) assertEquals(e.title, "blue & green", Address.searched(Address.of("blue & green", e)))
        assertNull(Address.searched("https://example.org/search?q=x"))
    }

    @Test fun `home is told from the internet`() {
        for (h in listOf("localhost", "nas", "nas.local", "10.0.0.2", "172.16.1.1", "192.168.1.10", "100.64.0.1", "[::1]", "fd00::1", "fe80::1")) assertTrue(h, Address.isHome(h))
        for (h in listOf("example.org", "172.32.0.1", "8.8.8.8", "100.128.0.1", "localhost.example.org", "2606:4700::1", "", null)) assertFalse("$h", Address.isHome(h))
    }

    @Test fun `a site is scheme, host and port`() {
        assertEquals("https://example.org", Address.site("https://example.org/a#b"))
        assertEquals("http://[::1]:81", Address.site("http://[::1]:81/"))
        assertEquals("example.org:8443", Address.name("https://www.example.org:8443/x"))
        assertFalse(Address.ordinary("about:blank"))
    }

    // ---- Tabs

    private fun book(vararg urls: String) = urls.fold(TabBook()) { b, u -> b.add(u, 1) }

    @Test fun `a link's tab opens beside its page, and closing it goes back there`() {
        val b = book("https://a.example", "https://b.example").select(1, 2).add("https://a.example/1", 3, opener = 1).select(1, 4).add("https://a.example/2", 5, opener = 1)
        assertEquals(listOf(1L, 3L, 4L, 2L), b.tabs.map { it.id })
        assertEquals(1L, b.close(4).current)
    }

    @Test fun `closed tabs come back where they were, private ones never`() {
        val b = book("https://a.example", "https://b.example", "https://c.example").close(2, "state")
        val (back, was) = b.reopen(9)!!
        assertEquals(listOf(1L, 2L, 3L), back.tabs.map { it.id })
        assertEquals("state", was.state)
        val p = b.add("https://secret.example", 1, private = true)
        assertEquals(1, p.close(p.current!!).closed.size)
    }

    @Test fun `the last private tab doesn't lead to an ordinary one`() {
        val b = book("https://a.example").add("https://secret.example", 1, private = true)
        assertNull(b.close(b.current!!).current)
    }

    @Test fun `what is kept on disk has no private tab, group of one or address`() {
        var b = book("https://a.example").add("https://secret.example", 1, private = true).add("https://secret.example/2", 1, private = true)
        b = b.group(listOf(2, 3), name = "Hidden name")
        val text = b.toJson()
        assertFalse("secret" in text)
        assertFalse("Hidden" in text)
        assertEquals(listOf(1L), TabBook.fromJson(text).tabs.map { it.id })
    }

    @Test fun `tabs come back as they were, and a broken file is no tabs`() {
        val b = book("https://a.example", "https://b.example", "https://c.example", "https://d.example").group(listOf(2, 4), name = "Trip").pin(3, true).close(1)
        val r = TabBook.fromJson(b.toJson())
        assertEquals(b.tabs, r.tabs)
        assertEquals(b.groups, r.groups)
        assertEquals(b.current, r.current)
        assertEquals(b.closed.map { it.tab }, r.closed.map { it.tab })
        assertEquals(b.next, r.next)
        for (bad in listOf(null, "", "{", "[]", """{"tabs":7}""")) assertEquals(0, TabBook.fromJson(bad).tabs.size)
        assertEquals(1, TabBook.fromJson("""{"v":1,"groups":[],"tabs":[{"id":4,"url":"https://a.example","group":9},{"id":"x"},5]}""").tabs.size)
    }

    @Test fun `groups stay together and pinned tabs first`() {
        val b = book("https://a.example", "https://b.example", "https://c.example", "https://d.example").group(listOf(1, 4)).pin(3, true)
        assertEquals(listOf(3L, 1L, 4L, 2L), b.tabs.map { it.id })
        assertEquals(0, b.ungroup(1).ungroup(4).groups.size)
    }

    // ---- Suggestions

    @Test fun `the site you go to most comes first, and one page only once`() {
        val now = 1_000_000_000_000
        val all = listOf(
            Known("https://garden.example/", "Garden", Known.From.HISTORY, 20, now),
            Known("https://www.garden.example", "Garden", Known.From.HISTORY, 1, now),
            Known("https://other.example/garden", "Shed", Known.From.HISTORY, 2, now),
            Known("https://news.example/", "News", Known.From.TAB, tab = 5),
        )
        val got = Suggest.of("gar", all, now)
        assertEquals(listOf("https://garden.example/", "https://other.example/garden"), got.map { it.url })
        assertEquals("garden.example", Suggest.finish("ga", all))
        assertNull(Suggest.finish("g", all))
        assertEquals(emptyList<Known>(), Suggest.of("garden zebra", all, now))
    }

    @Test fun `thousands of pages are looked through within a frame`() {
        val all = (1..5000).map { Known("https://site$it.example/page/$it", "A page about thing $it", Known.From.HISTORY, it % 9, it.toLong()) }
        repeat(30) { Suggest.of("thing 49", all, 10_000) }
        val began = System.nanoTime()
        repeat(10) { Suggest.of("thing 49", all, 10_000) }
        val ms = (System.nanoTime() - began) / 10_000_000.0
        println("suggestions among 5000 pages: %.1f ms".format(ms))
        assertTrue("$ms ms", ms < 60)
    }

    // ---- Links to other apps

    @Test fun `other apps are asked about, and what is dangerous never opens`() {
        assertEquals(Beyond.Page, Links.of("https://example.org/"))
        for (u in listOf("javascript:alert(1)", "JAVASCRIPT:x", "file:///sdcard/a", "content://x/y", "intent:#Intent;scheme=javascript;end", "intent:#Intent;scheme=FILE;end", "intent://x")) assertEquals(u, Beyond.No, Links.of(u))
        assertEquals("call +61 400", (Links.of("tel:+61%20400") as Beyond.App).what)
        assertEquals("write a mail to a@example.org", (Links.of("mailto:a@example.org?body=x") as Beyond.App).what)
        assertTrue(Links.of("market://details?id=a.b") is Beyond.App)
    }

    @Test fun `an intent gives its address, package and fallback, and never a component`() {
        val a = Links.of("intent://pay/1#Intent;scheme=shop;package=org.example.shop;component=org.example.shop/.Secret;SEL;S.browser_fallback_url=https%3A%2F%2Fexample.org%2F;end") as Beyond.App
        assertEquals("shop://pay/1", a.uri)
        assertEquals("org.example.shop", a.pkg)
        assertEquals("https://example.org/", a.fallback)
        assertNull((Links.of("intent://x#Intent;scheme=shop;S.browser_fallback_url=javascript%3Aalert(1);end") as Beyond.App).fallback)
        assertNull((Links.of("intent://x#Intent;scheme=shop;package=../../x;end") as Beyond.App).pkg)
    }

    // ---- Names of downloads

    private val ext = { m: String -> mapOf("application/pdf" to "pdf")[m] }

    @Test fun `a download can't choose its folder or hide what it is`() {
        assertEquals("passwd", Names.of("attachment; filename=\"../../etc/passwd\"", "https://example.org/x", null, ext))
        assertEquals("photogpj.exe", Names.of("attachment; filename=\"photo\u202egpj.exe\"", "https://example.org/x", null, ext))
        assertEquals("hidden", Names.of("attachment; filename=\".hidden\"", "https://example.org/x", null, ext))
        assertEquals("Rechnung März.pdf", Names.of("attachment; filename=x.pdf; filename*=UTF-8''Rechnung%20M%C3%A4rz.pdf", "https://example.org/x", null, ext))
        assertEquals("report.pdf", Names.of(null, "https://example.org/a/report?x=/y.exe", "application/pdf; q=1", ext))
        assertEquals("download", Names.of(null, "https://example.org/", null, ext))
        assertEquals("download", Names.of(null, "blob:https://example.org/77-88", null, ext))
        val long = Names.of("attachment; filename=\"${"a".repeat(400)}.tar\"", "https://example.org/", null, ext)
        assertTrue(long.length <= 120 && long.endsWith(".tar"))
    }

    @Test fun `a site is called what it calls itself`() {
        assertEquals("Garden", Names.site("Planting guide | Garden", "https://garden.example/a"))
        assertEquals("Planting guide", Names.site("Planting guide - 2026", "https://x.example/"))
        assertEquals("x.example", Names.site(" ", "https://x.example/"))
    }

    // ---- What sites may ask

    @Test fun `location and notifications are no until said otherwise`() {
        assertEquals(Answer.NO, Asks.answer(Ask.LOCATION, null, Asks.AT_FIRST))
        assertEquals(Answer.YES, Asks.answer(Ask.LOCATION, true, Asks.AT_FIRST))
        assertEquals(Answer.ASK, Asks.answer(Ask.CAMERA, null, Asks.AT_FIRST))
        assertEquals(Asks.AT_FIRST, Asks.read(null))
        assertEquals(setOf(Ask.CAMERA), Asks.read(Asks.write(setOf(Ask.CAMERA))))
        assertEquals(emptySet<Ask>(), Asks.read("[]"))
    }

    // ---- Bookmarks

    private fun page(id: String, parent: String, pos: Double = 1.0) = Mark(id, parent, id, "https://$id.example/", pos)
    private fun folder(id: String, parent: String, pos: Double = 1.0) = Mark(id, parent, id, null, pos)

    @Test fun `bookmarks lie in their folders, in order`() {
        val t = MarkTree(listOf(page("b", MarkTree.BAR, 2.0), page("a", MarkTree.BAR, 1.0), folder("f", MarkTree.BAR, 3.0), page("c", "f")))
        assertEquals(listOf("a", "b", "f"), t.inside(MarkTree.BAR).map { it.id })
        assertEquals(listOf("f", "c"), t.whole("f").map { it.id })
        assertEquals(listOf(MarkTree.BAR to 0, "f" to 1, MarkTree.OTHER to 0), t.folders())
        assertEquals("c", t.of("https://c.example/")!!.id)
        assertTrue(t.end("f") > 1.0)
    }

    @Test fun `lost ones, circles and what isn't a page never disappear or open`() {
        val t = MarkTree(listOf(page("lost", "gone"), folder("x", "y"), folder("y", "x"), page("in", "x"), page("under", "lost"), Mark("bad", MarkTree.BAR, "bad", "javascript:alert(1)", 1.0)))
        assertNull(t["bad"])
        val all = HashSet<String>()
        for (r in listOf(MarkTree.BAR) + t.roots()) for (m in t.inside(r)) all += t.whole(m.id).map { it.id }
        assertEquals(setOf("lost", "x", "y", "in", "under"), all)
    }

    @Test fun `a folder can't be moved into itself`() {
        val t = MarkTree(listOf(folder("a", MarkTree.BAR), folder("b", "a")))
        assertEquals(listOf(MarkTree.BAR, MarkTree.OTHER), t.folders(except = "a").map { it.first })
    }
}
