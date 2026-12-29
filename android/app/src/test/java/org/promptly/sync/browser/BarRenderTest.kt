package org.promptly.sync.browser

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.browser.core.Tab
import org.promptly.sync.browser.core.TabBook
import org.promptly.sync.browser.ui.AddressBar
import org.promptly.sync.browser.ui.BarHands
import org.promptly.sync.browser.ui.BrowserTheme
import org.promptly.sync.browser.ui.look
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * The browser's bar, drawn for real on a small phone: it floats, with the measures of the web's
 * bar (12 from the edges, 62 high, 48 for a button). Each picture is also written to
 * build/browser-bar-render/ to look at.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h640dp-xhdpi", application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BarRenderTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val out = File("build/browser-bar-render").apply { mkdirs() }

    private object Still : BarHands {
        override fun type() = Unit
        override fun grid() = Unit
        override fun menu() = Unit
        override fun shield() = Unit
        override fun new() = Unit
        override fun slide(by: Float) = Unit
        override fun slid(velocity: Float) = Unit
        override fun held() = Unit
    }

    private fun put(name: String, value: Any) = Browser::class.java.getDeclaredField(name).run {
        isAccessible = true
        @Suppress("UNCHECKED_CAST")
        if (name.endsWith("\$delegate")) (get(Browser) as MutableState<Any>).value = value else set(Browser, value)
    }

    @Before
    fun start() = put("settings", Settings(ctx))

    private fun tabs(url: String?, private: Boolean = false) = put("book\$delegate", TabBook(listOf(Tab(1, url, private = private), Tab(2, null, private = private)), current = 1))

    private fun draw(name: String, dark: Boolean = false, private: Boolean = false, content: @Composable () -> Unit): Bitmap {
        val component = ComponentName(ctx, ComponentActivity::class.java)
        shadowOf(ctx.packageManager).addActivityIfNotPresent(component)
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val view = ComposeView(activity).apply { setContent { BrowserTheme(dark, private) { Column(Modifier.background(look.bg)) { content() } } } }
        activity.setContentView(view)
        shadowOf(android.os.Looper.getMainLooper()).idle()
        view.measure(View.MeasureSpec.makeMeasureSpec(720, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1280, View.MeasureSpec.AT_MOST))
        view.layout(0, 0, view.measuredWidth, view.measuredHeight)
        val b = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(b))
        File(out, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return b
    }

    @Composable
    private fun Bar(atTop: Boolean = false, wide: Boolean = false) = AddressBar(Page(1), atTop, wide, Still)

    @Test
    fun it_floats_at_the_bottom() {
        tabs("https://www.example.com/")
        val b = draw("page-light") { Bar() }
        assertEquals("82 high, at two pixels each", 164, b.height)
        val paper = b.getPixel(4, 80)
        val card = b.getPixel(360, 22)
        assertNotEquals(paper, card)
        assertEquals("nothing of it within 12 of the edge", paper, b.getPixel(18, 80))
        assertEquals("nor under it", paper, b.getPixel(360, 160))
        assertEquals("a grey button, 19 from the edge", b.getPixel(44, 100), b.getPixel(128, 100))
        assertNotEquals(card, b.getPixel(44, 100))
    }

    @Test
    fun it_is_a_strip_at_the_top() {
        tabs("https://www.example.com/")
        val b = draw("page-top") { Bar(atTop = true) }
        assertEquals(124, b.height)
        assertEquals("as wide as the screen", b.getPixel(360, 4), b.getPixel(2, 60))
    }

    @Test
    fun the_others_to_look_at() {
        tabs("https://www.example.com/")
        draw("page-dark", dark = true) { Bar() }
        val page = Page(1).apply { Page::class.java.getDeclaredField("engine\$delegate").run { isAccessible = true; (get(this@apply) as MutableIntState).intValue = 12 } }
        draw("blocked") { AddressBar(page, false, false, Still) }
        tabs("https://accounts.shop.example-of-a-long-name.com/")
        draw("long") { Bar() }
        tabs(null)
        draw("start-light") { Bar() }
        tabs("https://news.example.org/a", private = true)
        draw("private", private = true) { Bar() }
        Browser.settings.buttonsLeft = true
        draw("left") { Bar() }
        draw("wide") { Bar(atTop = true, wide = true); Box(Modifier.fillMaxWidth()) { Spacer(Modifier.height(4.dp)) } }
    }
}
