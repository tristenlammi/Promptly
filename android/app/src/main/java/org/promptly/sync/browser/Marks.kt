package org.promptly.sync.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** A bookmark, or a folder of them (no address). */
data class Mark(val id: String, val parent: String, val title: String, val address: String?, val pos: Double) {
    val url: String get() = address ?: ""
}

/** The bookmarks from the vault, while it is open. They live there and nowhere else. */
object Marks {
    enum class State { UNKNOWN, NONE, LOCKED, OPEN }

    var state by mutableStateOf(State.UNKNOWN)
        internal set
    var all by mutableStateOf<List<Mark>>(emptyList())
        internal set

    val list: List<Mark> get() = all.filter { it.address != null }

    fun of(url: String?): Mark? = if (url == null) null else list.firstOrNull { it.address == url }
}
