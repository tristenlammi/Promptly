package org.promptly.sync.browser.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray

/** What sites may ask for. A kind that is off is refused without a question, for every site; a
 *  site's own answer goes first. The twin of the desktop app's `web/sites.rs`. */
enum class Ask(val title: String, val asks: String) {
    LOCATION("Location", "know where you are"),
    NOTIFICATIONS("Notifications", "send you notifications"),
    CAMERA("Camera", "use your camera"),
    MICROPHONE("Microphone", "use your microphone"),
    STORAGE("Keep data for good", "keep data on this phone for good"),
    DEVICES("Devices near you", "reach other devices on your network"),
    PROTECTED("Protected video", "play protected video"),
}

enum class Answer { YES, NO, ASK }

object Asks {
    /** Off until the person says otherwise: hardly a site needs them, and many ask. */
    val AT_FIRST: Set<Ask> = setOf(Ask.LOCATION, Ask.NOTIFICATIONS)

    fun answer(ask: Ask, own: Boolean?, never: Set<Ask>): Answer = when {
        own != null -> if (own) Answer.YES else Answer.NO
        ask in never -> Answer.NO
        else -> Answer.ASK
    }

    fun read(text: String?): Set<Ask> = runCatching {
        Json.parseToJsonElement(text!!).jsonArray.mapNotNull { e -> (e as? JsonPrimitive)?.contentOrNull?.let { n -> Ask.entries.firstOrNull { it.name == n } } }.toSet()
    }.getOrDefault(AT_FIRST)

    fun write(never: Set<Ask>): String = JsonArray(never.map { JsonPrimitive(it.name) }).toString()
}
