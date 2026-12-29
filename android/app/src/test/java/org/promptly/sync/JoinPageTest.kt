package org.promptly.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** An invite scanned with the photo backup's scanner opens in the browser. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class JoinPageTest {
    @Test
    fun invitesAndPhoneCodes() {
        for (link in listOf("https://home.example.org/join#abcdefghijklmnopqrstuvwxy2", "http://192.168.1.20:8087/join#phone.0f0f")) {
            assertEquals(link, Api.joinPage(link).toString())
            assertNull(Api.parseLink(link))
        }
    }

    @Test
    fun nothingElse() {
        for (other in listOf("https://home.example.org/join", "https://home.example.org/sync?code=1", "javascript:/join#x", "tel:123", "hello"))
            assertNull(other, Api.joinPage(other))
    }
}
