package org.promptly.sync.clock

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.promptly.sync.Store

/**
 * Debug builds, adb only: links the app to a pretend server on the emulator's host, for what
 * the Clock asks a server for (your day, other devices' timers).
 *
 * adb shell am broadcast -n org.promptly.app/org.promptly.sync.clock.ClockDebug --ei port 8791 --es device "Test phone"
 *
 * A real server on this computer: add `--es user NAME --es key APP_PASSWORD`.
 * With `--ez push true` instead: what the silent push does ("ask again").
 */
class ClockDebug : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getBooleanExtra("push", false)) return ClockSync.soon(context)
        val port = intent.getIntExtra("port", 0)
        val store = Store(context)
        store.account = if (port == 0) null else Store.Account("http://10.0.2.2:$port", intent.getStringExtra("user") ?: "pretend", intent.getStringExtra("key") ?: "pretend", intent.getStringExtra("device") ?: "Test phone")
        store.unlinked = false
        ClockSync.soon(context)
    }
}
