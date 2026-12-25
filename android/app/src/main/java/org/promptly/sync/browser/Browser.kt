package org.promptly.sync.browser

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.Tab
import org.promptly.sync.browser.core.TabBook
import java.io.File
import java.util.concurrent.Executors

/** What the tabs are, and the engine's sessions behind them. One for the browser's process: the
 *  screen comes and goes, this stays. On the main thread unless it says otherwise; anything that
 *  touches the disk goes through [io]. */
@SuppressLint("StaticFieldLeak")
object Browser {
    const val TAG = "PromptlyBrowser"

    /** This many pages are kept running; older ones are put away and come back as they were. */
    private const val LIVE = 5

    lateinit var app: Context
        private set
    lateinit var settings: Settings
        private set
    lateinit var store: Store
        private set

    private val main = Handler(Looper.getMainLooper())
    private val disk = Executors.newSingleThreadExecutor { r -> Thread(r, "browser-disk").apply { priority = Thread.MIN_PRIORITY + 1 } }

    var book by mutableStateOf(TabBook())
        private set

    /** The pages there have been something to know about since the start. */
    private val pages = HashMap<Long, Page>()

    var answers by mutableStateOf<Map<String, Map<Ask, Boolean>>>(emptyMap())
        private set

    /** The screen, while there is one. */
    var screen: Screen? = null

    /** What pages ask, in order. The screen shows the first one that belongs to the tab in front. */
    val prompts = mutableStateListOf<Prompt>()

    interface Screen {
        fun show(page: Page)
        fun say(text: String, action: String? = null, run: (() -> Unit)? = null)
        fun context(page: Page, hit: Hit)
        fun fullScreen(page: Page, on: Boolean)
        fun barsBack()
        fun shield()
        fun closeRooms()
        fun composited(page: Page)

        /** Asks Android for the app's own permissions. */
        fun phone(permissions: List<String>, done: (Boolean) -> Unit)
        fun pick(page: Page, prompt: GeckoSession.PromptDelegate.FilePrompt, done: (List<Uri>) -> Unit)
        fun dateTime(prompt: GeckoSession.PromptDelegate.DateTimePrompt, done: (String?) -> Unit)
    }

    fun io(work: () -> Unit) {
        disk.execute { runCatching(work).onFailure { Log.w(TAG, "disk: ${it.javaClass.simpleName}") } }
    }

    fun ui(work: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) work() else main.post(work)
    }

    fun later(ms: Long, work: () -> Unit) = main.postDelayed(work, ms)

    private val folder: File get() = File(app.filesDir, "browser").apply { mkdirs() }
    private val tabsFile: File get() = File(folder, "tabs.json")

    val ready: Boolean get() = this::app.isInitialized

    fun init(context: Context) {
        if (ready) return
        app = context.applicationContext
        settings = Settings(app)
        store = Store(app)
        // Read here: it is small, and there is nothing to show without it.
        book = TabBook.fromJson(runCatching { tabsFile.readText() }.getOrNull())
        if (book.tabs.isEmpty()) book = book.add(null, now())
        io {
            store.tidyDownloads()
            val kept = store.answers()
            val open = store.openSites()
            ui {
                answers = kept
                Shield.open = open
            }
            val ids = book.tabs.mapTo(HashSet()) { it.id }
            Pictures.sweep(folder, ids)
            States.sweep(ids)
        }
    }

    fun ask(prompt: Prompt) {
        // A page that floods the screen with questions gets no more answers.
        if (prompts.count { it.page === prompt.page } >= 5) prompt.dismiss() else prompts.add(prompt)
    }

    fun everySession(run: (GeckoSession) -> Unit) = pages.values.toList().forEach { p -> p.session?.let(run) }

    fun everyPage(run: (Page) -> Unit) = pages.values.toList().forEach(run)

    fun pageOf(session: GeckoSession): Page? = pages.values.firstOrNull { it.session === session }

    fun now() = System.currentTimeMillis()

    // ---- The book

    private var writing = false

    /** Every change to the tabs goes through here: it is written a little later, off this thread. */
    private fun change(new: TabBook) {
        book = new
        if (writing) return
        writing = true
        later(600) { write() }
    }

    fun write() {
        writing = false
        val text = book
        io {
            val part = File(folder, "tabs.part")
            part.writeText(text.toJson())
            if (!part.renameTo(tabsFile)) part.delete()
        }
    }

    fun change(edit: (TabBook) -> TabBook) = change(edit(book))

    fun page(id: Long): Page = pages[id] ?: Page(id).also {
        pages[id] = it
        if (book.find(id)?.private == false) it.kept = States.of(id)
    }

    val current: Page? get() = book.current?.let(::page)

    /** Opens an address in a tab of its own. */
    fun open(url: String?, private: Boolean = book.tab?.private == true, opener: Long? = null, behind: Boolean = false, session: GeckoSession? = null): Long {
        val id = book.next
        change(book.add(url, now(), private, opener, select = !behind))
        val p = page(id)
        if (session != null) p.adopt(session)
        if (!behind) show()
        return id
    }

    /** Goes to an address in the tab in front. */
    fun go(url: String) {
        val tab = book.tab ?: return run { open(url) }
        change(book.edit(tab.id) { it.copy(url = url, title = "") })
        page(tab.id).load(url)
        show()
    }

    fun select(id: Long) {
        if (id != book.current) {
            screen?.barsBack()
            change(book.select(id, now()))
        }
        show()
    }

    fun close(id: Long) {
        val state = pages[id]?.kept?.toString()
        val private = book.find(id)?.private == true
        change(book.close(id, state))
        pages.remove(id)?.end()
        Pictures.drop(id, folder)
        States.drop(id)
        if (private && book.tabs.none { it.private }) endPrivate()
        if (book.tabs.isEmpty()) change(book.add(null, now()))
        if (book.tab == null) book.tabs.lastOrNull { !it.private }?.let { change(book.select(it.id, now())) } ?: change(book.add(null, now()))
        show()
    }

    fun closeAll(private: Boolean) {
        val before = book
        val ids = before.side(private).map { it.id }
        val states = ids.associateWith { pages[it]?.kept?.toString() }
        for (id in ids) {
            change(book.close(id, states[id]))
            pages.remove(id)?.end()
            Pictures.drop(id, folder)
            States.drop(id)
        }
        if (private) endPrivate()
        if (book.tabs.isEmpty()) change(book.add(null, now()))
        if (book.tab == null) change(book.select(book.tabs.last().id, now()))
        show()
    }

    fun reopen(id: Long? = null) {
        val (new, back) = book.reopen(now(), id) ?: return
        change(new)
        page(back.tab.id).kept = back.state?.let { runCatching { GeckoSession.SessionState.fromString(it) }.getOrNull() }
        show()
    }

    /** Undoes "Close all": the tabs as they were, asleep, each waking where it was. */
    fun restore(before: TabBook) {
        val now = book.tabs.filter { it.url != null }
        val states = book.closed.associate { it.tab.id to it.state }
        change(before.copy(tabs = before.tabs + now.filter { n -> before.tabs.none { it.id == n.id } }, next = maxOf(before.next, book.next), closed = before.closed))
        for (t in before.tabs) page(t.id).kept = states[t.id]?.let { s -> runCatching { GeckoSession.SessionState.fromString(s) }.getOrNull() }
        show()
    }

    /** Nothing of private tabs stays: the engine drops their cookies with the last session, and
     *  this drops what it might still hold. */
    private fun endPrivate() {
        Pictures.dropPrivate()
    }

    /** Brings the tab in front to the screen, starting or waking its page. */
    fun show() {
        val tab = book.tab ?: return
        val p = page(tab.id)
        screen?.show(p)
        trim()
    }

    /** Puts pages away that have not been looked at for longest. What plays goes on. */
    fun trim(keep: Int = LIVE) {
        val front = book.current
        val live = pages.values.filter { it.session != null && it.id != front && !it.playing }
            .sortedByDescending { book.find(it.id)?.seen ?: 0 }
        live.drop((keep - 1).coerceAtLeast(0)).forEach { it.sleep() }
    }

    // ---- What a page tells

    internal fun moved(page: Page, url: String) {
        val tab = book.find(page.id) ?: return
        if (tab.url != url) change(book.edit(tab.id) { it.copy(url = url) })
    }

    internal fun titled(page: Page, title: String) {
        val tab = book.find(page.id) ?: return
        if (tab.title != title) change(book.edit(tab.id) { it.copy(title = title) })
        val url = tab.url
        if (!tab.private && settings.history && url != null && Address.ordinary(url)) io { store.titled(url, title) }
    }

    internal fun visited(page: Page, url: String) {
        val tab = book.find(page.id) ?: return
        if (tab.private || !settings.history || !Address.ordinary(url)) return
        val at = now()
        val title = tab.title
        io { store.visited(url, if (tab.url == url) title else "", at) }
    }

    fun answer(site: String, ask: Ask, yes: Boolean?) {
        val of = (answers[site] ?: emptyMap()).toMutableMap()
        if (yes == null) of.remove(ask) else of[ask] = yes
        answers = if (of.isEmpty()) answers - site else answers + (site to of)
        io { store.answer(site, ask, yes) }
        Permits.reset(site, ask)
    }

    fun forgetAnswers() {
        answers = emptyMap()
        io { store.forgetAnswers() }
        Permits.reset(null, null)
    }

    fun picture(id: Long): Bitmap? = Pictures.of(id, folder)

    fun keepPicture(id: Long, bitmap: Bitmap, empty: () -> Unit) = Pictures.keep(id, bitmap, book.find(id)?.private == true, folder, empty)

    fun settingsFor(tab: Tab): GeckoSessionSettings = GeckoSessionSettings.Builder()
        .usePrivateMode(tab.private)
        .useTrackingProtection(settings.block)
        .userAgentMode(if (tab.desktop) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP else GeckoSessionSettings.USER_AGENT_MODE_MOBILE)
        .viewportMode(if (tab.desktop) GeckoSessionSettings.VIEWPORT_MODE_DESKTOP else GeckoSessionSettings.VIEWPORT_MODE_MOBILE)
        .suspendMediaWhenInactive(false)
        .build()
}
