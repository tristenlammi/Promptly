package org.promptly.sync.browser.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.promptly.sync.browser.Hit
import org.promptly.sync.browser.Page

/** What is over the page. */
enum class Over { TYPE, GRID, HISTORY, MARKS, SAVES, SETTINGS, SITES, CLEAR, OTHERS }

sealed class Sheet {
    data object Menu : Sheet()
    data object Shield : Sheet()
    data class Held(val page: Page, val hit: Hit) : Sheet()
    data object Size : Sheet()
    data class Star(val id: String) : Sheet()
    data class Send(val tabs: List<org.promptly.sync.browser.Post.Page>) : Sheet()
}

class Line(val text: String, val action: String?, val run: (() -> Unit)?)

/** What the screen shows besides the page. Kept by the activity. */
class Ui {
    var over by mutableStateOf<Over?>(null)
    var sheet by mutableStateOf<Sheet?>(null)
    var finding by mutableStateOf(false)

    /** Which side of the tab grid: ordinary or private. */
    var gridPrivate by mutableStateOf(false)

    /** How far the bars are away, 0 to 1. Read while drawing only, so scrolling composes nothing. */
    var away by mutableFloatStateOf(0f)
    var pull by mutableFloatStateOf(0f)
    var reloading by mutableStateOf(false)

    /** The page slides sideways under a swipe over the address bar, in pixels. */
    var slide by mutableFloatStateOf(0f)

    /** The engine has drawn the page in front since it was put on the screen. */
    var drawn by mutableStateOf(false)
    var line by mutableStateOf<Line?>(null)
    var full by mutableStateOf(false)
    var small by mutableStateOf(false)
    var topBar by mutableIntStateOf(0)
    var bottomBar by mutableIntStateOf(0)

    /** Private tabs wait behind the fingerprint, if you asked for that. */
    var locked by mutableStateOf(false)
    var typed by mutableStateOf<String?>(null)

    /** What Back closes first. False when there is nothing over the page. */
    fun back(): Boolean {
        when {
            sheet != null -> sheet = null
            over == Over.SITES || over == Over.CLEAR -> over = Over.SETTINGS
            over != null -> over = null
            finding -> finding = false
            else -> return false
        }
        return true
    }
}
