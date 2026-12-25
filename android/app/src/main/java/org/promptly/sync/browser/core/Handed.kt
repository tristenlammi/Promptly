package org.promptly.sync.browser.core

import java.security.MessageDigest

/** What the page's switch says when it opens `promptly://browser`: where it was, so the Browser's
 *  switch leads back there.
 *
 *  Any site can open that address too, and Android names Chrome as the opener, never the page. So
 *  the page proves itself with the random key the launcher gave it (`#pl=`), which no other page
 *  can know. Without it nothing here is believed, and the Browser only comes forward. */
data class Handed(val projects: Boolean, val fromProjects: Boolean, val at: String?) {
    companion object {
        fun of(key: String?, get: (String) -> String?): Handed? {
            val theirs = get("key") ?: return null
            if (key.isNullOrEmpty() || !MessageDigest.isEqual(key.toByteArray(), theirs.toByteArray())) return null
            return Handed(get("projects") == "1", get("side") == "projects", get("at")?.takeIf(::path))
        }

        /** A path on your own server, as the launcher takes it (SuiteLauncher.safePath). */
        private fun path(s: String) = s.startsWith("/") && !s.startsWith("//") && s.length < 2000 && s.none { it == '\\' || it <= ' ' || it == '\u007f' }
    }
}
