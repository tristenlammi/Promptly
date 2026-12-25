package org.promptly.sync.browser

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.Asks
import org.promptly.sync.browser.core.SearchEngine

/** The browser's settings on this phone. Only read and written in the browser's process. */
class Settings private constructor(private val p: SharedPreferences) {
    constructor(context: Context) : this(context.applicationContext.getSharedPreferences("browser", Context.MODE_PRIVATE))

    enum class Look { PHONE, LIGHT, DARK }

    private fun <T> kept(first: T, write: SharedPreferences.Editor.(T) -> Unit) = object : kotlin.properties.ReadWriteProperty<Any?, T> {
        private var now by mutableStateOf(first)
        override fun getValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>): T = now
        override fun setValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>, value: T) {
            now = value
            p.edit().apply { write(value) }.apply()
        }
    }

    var barAtTop: Boolean by kept(p.getBoolean("bar_top", false)) { putBoolean("bar_top", it) }
    var buttonsLeft: Boolean by kept(p.getBoolean("buttons_left", false)) { putBoolean("buttons_left", it) }

    /** Where the last bookmark went, and the next one goes. */
    var markFolder: String by kept(p.getString("mark_folder", null) ?: "root:bar") { putString("mark_folder", it) }

    /** Promptly | Projects | Browser on top. */
    var sides: Boolean by kept(p.getBoolean("sides", true)) { putBoolean("sides", it) }
    var barHides: Boolean by kept(p.getBoolean("bar_hides", true)) { putBoolean("bar_hides", it) }
    var look: Look by kept(Look.entries.firstOrNull { it.name == p.getString("look", null) } ?: Look.PHONE) { putString("look", it.name) }
    var engine: SearchEngine by kept(SearchEngine.named(p.getString("search", null))) { putString("search", it.name) }

    /** Ask the search engine for ideas while typing. Off: what is typed stays here until it's sent. */
    var ideas: Boolean by kept(p.getBoolean("ideas", false)) { putBoolean("ideas", it) }
    var history: Boolean by kept(p.getBoolean("history", true)) { putBoolean("history", it) }
    var textSize: Float by kept(p.getFloat("text", 1f)) { putFloat("text", it) }
    var zoomAnywhere: Boolean by kept(p.getBoolean("zoom", true)) { putBoolean("zoom", it) }
    var block: Boolean by kept(p.getBoolean("block", true)) { putBoolean("block", it) }
    var safe: Boolean by kept(p.getBoolean("safe", true)) { putBoolean("safe", it) }
    var privateLock: Boolean by kept(p.getBoolean("private_lock", false)) { putBoolean("private_lock", it) }
    var askToSwipe: Boolean by kept(p.getBoolean("hint", true)) { putBoolean("hint", it) }
    var never: Set<Ask> by kept(Asks.read(p.getString("never", null))) { putString("never", Asks.write(it)) }

    /** Which of Promptly's sides this person has, as the page last said (see [Sides]). */
    var projects: Boolean by kept(p.getBoolean("projects", false)) { putBoolean("projects", it) }

    val scheme: Int
        get() = when (look) {
            Look.PHONE -> GeckoRuntimeSettings.COLOR_SCHEME_SYSTEM
            Look.LIGHT -> GeckoRuntimeSettings.COLOR_SCHEME_LIGHT
            Look.DARK -> GeckoRuntimeSettings.COLOR_SCHEME_DARK
        }
}
