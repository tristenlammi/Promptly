package org.promptly.sync.browser

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import androidx.core.graphics.drawable.toBitmap
import org.promptly.app.Apps

/** The Promptly folder of the bookmarks: the person's own apps. Each has a launcher in this app
 *  already, which knows its page on their server; the ones not on the home screen are switched
 *  off there, and open inside Promptly instead. */
object PromptlyApps {
    class One(val name: String, val icon: Bitmap?, private val part: ComponentName, private val path: String?, private val own: Boolean) {
        fun open(c: Context) {
            val i = if (own) Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setComponent(part)
            else Intent(Intent.ACTION_VIEW).setClassName(c, "org.promptly.app.PromptlyLauncher").putExtra("org.promptly.app.OPEN_PATH", path ?: "/")
            runCatching { c.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }

    /** Off the main thread: it reads the icons. */
    fun all(c: Context): List<One> = Apps.ALL.filter { it[0] != "browser" }.mapNotNull { (_, label, name) ->
        runCatching {
            val part = ComponentName(c, name)
            val pm = c.packageManager
            val info = pm.getActivityInfo(part, PackageManager.GET_META_DATA or PackageManager.MATCH_DISABLED_COMPONENTS)
            val on = when (pm.getComponentEnabledSetting(part)) {
                PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> info.enabled
                else -> pm.getComponentEnabledSetting(part) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            }
            val path = info.metaData?.getString("org.promptly.app.PATH")
            // Passwords is a screen of this app, with no page to open instead.
            if (!on && path == null) null else One(label.removePrefix("P "), runCatching { info.loadIcon(pm).toBitmap(96, 96) }.getOrNull(), part, path, on)
        }.getOrNull()
    }
}
