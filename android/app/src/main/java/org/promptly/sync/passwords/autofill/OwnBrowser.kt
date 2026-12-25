// Promptly's own browser is a screen of this same app, so the lists that name other browsers can't
// name it. What stands for its certificate is that it is us: Android says which screen asks, and
// the address of a page comes from the engine's view, which nothing on a page can write to (D181).
package org.promptly.sync.passwords.autofill

import android.app.assist.AssistStructure
import android.content.ComponentName
import android.content.Context
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.promptly.sync.browser.BrowserActivity
import org.promptly.sync.passwords.core.fromB64u
import org.promptly.sync.passwords.core.hex

object OwnBrowser {
    fun isIt(context: Context, screen: ComponentName): Boolean = screen.packageName == context.packageName && screen.className == BrowserActivity::class.java.name

    /** This app's other screens, which its own service has no business with. */
    fun other(context: Context, s: AssistStructure): Boolean = s.activityComponent.packageName == context.packageName && !isIt(context, s.activityComponent)

    /** An entry like those of the bundled list, for Credential Manager's `getOrigin`. */
    fun entry(context: Context): JsonObject? {
        val fps = signingCerts(context, context.packageName).map { hex(fromB64u(it)).uppercase().chunked(2).joinToString(":") }
        if (fps.isEmpty()) return null
        return JsonObject(mapOf(
            "type" to JsonPrimitive("android"),
            "info" to JsonObject(mapOf(
                "package_name" to JsonPrimitive(context.packageName),
                "signatures" to JsonArray(fps.map { JsonObject(mapOf("build" to JsonPrimitive("release"), "cert_fingerprint_sha256" to JsonPrimitive(it))) }),
            )),
        ))
    }
}
