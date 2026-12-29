package org.promptly.sync.clock

import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Bundle
import java.util.UUID

/**
 * `promptly://clock/soft?id=…&ms=…&label=…`: a rest between sets, handed over by a page on this
 * phone when there's no connection to tell the server ([ClockSync] does it otherwise), so the
 * phone still buzzes with its screen off. `ms=0` takes it away. Invisible, and shows nothing.
 *
 * Any web page could open it. That's why it can only be this: one soft timer of at most a
 * quarter of an hour, which makes one short sound that follows the phone's silent setting.
 */
class SoftTimerActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) take(this, intent?.data)
        finish()
        @Suppress("DEPRECATION") overridePendingTransition(0, 0)
    }

    companion object {
        internal fun take(ctx: Context, uri: Uri?) {
            if (uri?.host != "clock" || uri.path != "/soft") return
            val id = runCatching { UUID.fromString(uri.getQueryParameter("id")).toString() }.getOrNull() ?: return
            val ms = uri.getQueryParameter("ms")?.toLongOrNull() ?: return
            Ringer.init(ctx)
            val there = Clock.load(ctx).timers.firstOrNull { it.id == id }
            if (there != null && !there.soft) return
            if (ms <= 0) {
                if (there != null) Clock.cancelTimer(ctx, id)
                return
            }
            if (ms !in 1000..Clock.SOFT_LONGEST_MS || !Ringer.ready(ctx)) return
            Clock.rest(ctx, id, ms, uri.getQueryParameter("label").orEmpty().filterNot(Char::isISOControl))
        }
    }
}
