package org.promptly.sync.browser

import org.mozilla.geckoview.GeckoSession.PermissionDelegate
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.ContentPermission
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Ask

/** The engine remembers answers too. Ours are the ones that count, so the engine is told to
 *  forget a site's when one is changed here. */
object Permits {
    fun kind(permission: Int): Ask? = when (permission) {
        PermissionDelegate.PERMISSION_GEOLOCATION -> Ask.LOCATION
        PermissionDelegate.PERMISSION_DESKTOP_NOTIFICATION -> Ask.NOTIFICATIONS
        PermissionDelegate.PERMISSION_PERSISTENT_STORAGE -> Ask.STORAGE
        PermissionDelegate.PERMISSION_MEDIA_KEY_SYSTEM_ACCESS -> Ask.PROTECTED
        PermissionDelegate.PERMISSION_LOCAL_DEVICE_ACCESS, PermissionDelegate.PERMISSION_LOCAL_NETWORK_ACCESS -> Ask.DEVICES
        else -> null
    }

    /** For one site, or for all; one kind, or all of them. */
    fun reset(site: String?, ask: Ask?) {
        val storage = Engine.ifRunning()?.storageController ?: return
        storage.allPermissions.accept { all ->
            all?.forEach { p ->
                val k = kind(p.permission) ?: return@forEach
                if ((site == null || Address.site(p.uri) == site) && (ask == null || k == ask)) storage.setPermission(p, ContentPermission.VALUE_PROMPT)
            }
        }
    }

    /** The engine's own tracking protection, on one site. */
    fun tracking(site: String, off: Boolean) {
        val storage = Engine.ifRunning()?.storageController ?: return
        val page = Browser.current ?: return
        val p = page.permits.firstOrNull { it.permission == PermissionDelegate.PERMISSION_TRACKING && Address.site(it.uri) == site } ?: return
        val value = if (off) ContentPermission.VALUE_ALLOW else ContentPermission.VALUE_DENY
        if (page.tab?.private == true) storage.setPrivateBrowsingPermanentPermission(p, value) else storage.setPermission(p, value)
    }
}

