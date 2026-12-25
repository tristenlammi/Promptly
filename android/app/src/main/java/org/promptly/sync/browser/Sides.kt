package org.promptly.sync.browser

import android.app.Activity
import android.app.ActivityOptions
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import org.promptly.sync.browser.core.Handed

/** The switch between Promptly, Projects and Browser.
 *
 *  Promptly and Projects are one page in Chrome, in a task of its own; the Browser is another
 *  task of this app. The page draws the switch where this app says it can (`caps=browser`) and
 *  opens `promptly://browser`; the Browser draws the same switch in the same place and brings
 *  the page's task to the front again, as it was. */
object Sides {
    enum class Side { PROMPTLY, PROJECTS, BROWSER }

    private const val LAUNCHER = "org.promptly.app.PromptlyLauncher"
    private const val PAGE = "org.promptly.app.SIDE_URL"
    private const val OPEN = "org.promptly.app.OPEN_PATH"

    /** Where the page was when it handed over: its address, and which side it showed. */
    var from: Side = Side.PROMPTLY
        private set
    private var page: String? = null

    fun handed(data: Uri?) {
        if (data?.scheme != "promptly" || data.host != "browser") return
        val h = Handed.of(key()) { data.getQueryParameter(it) } ?: return
        Browser.settings.projects = h.projects
        from = if (h.fromProjects) Side.PROJECTS else Side.PROMPTLY
        page = h.at
    }

    /** The key this phone's own pages are opened with (SuiteLauncher.pageLocationKey). Made by the
     *  other process, so the file is looked at again. */
    @Suppress("DEPRECATION")
    private fun key(): String? = Browser.app.getSharedPreferences("promptly", Context.MODE_MULTI_PROCESS).getString("page_location_key", null)

    /** Back to the page. Without the flash of a new screen: both sides show the same switch, so
     *  what is under it simply changes. */
    fun go(activity: Activity, to: Side) {
        // The other half of the page: it is told at the address it is already at, so nothing loads again.
        val at = page?.substringBefore('#') ?: if (to == Side.PROJECTS) "/projects" else "/chat"
        val i = Intent(activity, ReturnActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
        if (to != from) i.putExtra(PAGE, "$at#side=${to.name.lowercase()}")
        from = to
        activity.startActivity(i, none(activity))
    }

    /** What [ReturnActivity] opens in the page's task, if anything. */
    fun page(activity: Activity): Intent? {
        val side = activity.intent.getStringExtra(PAGE)
        if (side == null && !activity.isTaskRoot) return null
        val i = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClassName(activity, LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION)
        // With no page there yet, it starts at its own beginning, or at Projects.
        if (side != null) if (activity.isTaskRoot) { if (side.endsWith("projects")) i.putExtra(OPEN, "/projects") } else {
            // Not the home screen's intent: with that, Android brings the task forward and drops the rest.
            // And with NEW_TASK, or the launcher starts itself once more to have it.
            i.setAction(PAGE).removeCategory(Intent.CATEGORY_LAUNCHER)
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(PAGE, side)
        }
        return i
    }

    fun none(context: Context): Bundle? = ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle()
}

/** `promptly://browser`, from the page's switch. Chrome opens other apps' screens with an
 *  animation it won't leave out, so it opens this one, which can't be seen, in the page's own
 *  task; and this one brings the Browser forward without any. */
class SwitchActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val i = Intent(this, BrowserActivity::class.java).setAction(BrowserActivity.ACTION_SWITCH).setData(intent.data)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
        startActivity(i, Sides.none(this))
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }
}

/** The way back: nothing to see either, and in the page's own task too. Bringing that task
 *  forward by the launcher's own intent works only if it was opened by a tap on the icon, not
 *  from a notification or a shortcut; an activity that belongs to it always finds it. */
class ReturnActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Sides.page(this)?.let { startActivity(it, Sides.none(this)) }
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }
}
