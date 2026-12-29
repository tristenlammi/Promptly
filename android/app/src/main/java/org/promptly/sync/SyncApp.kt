package org.promptly.sync

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.UserManager

class SyncApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // The "Hey Promptly" listener has a process of its own (WakeService), so that
        // nothing it does can stop the app. It needs none of what follows: only to
        // leave a note if it falls over.
        if (getProcessName().endsWith(":wake")) {
            org.promptly.sync.assistant.Crashes.watch(this, listenerOnly = true)
            return
        }
        // The Browser and its engine have processes of their own (":browser", ":tab…",
        // ":gpu…"). None of what follows is theirs, and what they were doing when one fell
        // over could name a page: no notes.
        if (getProcessName() != packageName) return
        // Alarms and timers, first of all: they ring before the phone's first unlock too,
        // when nothing else of the app may be read yet. The rest waits for the unlock.
        org.promptly.sync.clock.Ringer.init(this)
        if (getSystemService(UserManager::class.java).isUserUnlocked) return start()
        registerReceiver(object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                unregisterReceiver(this)
                start()
            }
        }, IntentFilter(Intent.ACTION_USER_UNLOCKED))
    }

    private fun start() {
        org.promptly.sync.assistant.Crashes.watch(this)
        Sync.channel(this)
        Sync.upgrade(this)
        // Your timers and alarms on your other devices.
        org.promptly.sync.clock.ClockSync.init(this)
        // Watch and phone: what is new in Health Connect, for Health.
        org.promptly.sync.watch.Watch.init(this)
        // DM calls: Chrome hands call pushes to the app (Delegation), which rings.
        org.promptly.sync.calls.CallCenter.init(this)
        org.promptly.sync.widgets.Widgets.upgrade(this)
        // Notifications shown by the app itself, once this phone is linked.
        org.promptly.sync.push.NativePush.start(this)
        // "Hey Promptly", if you've turned it on (off unless you have).
        org.promptly.sync.assistant.WakeWord.init(this)
        // The timeline and live location: start the background service again if it
        // should be running (Android stops it on every update, and now and then).
        org.promptly.sync.maps.LocationKeeper.init(this)
    }
}
