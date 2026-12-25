package org.promptly.sync.browser.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PlatformImeOptions
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Ideas
import org.promptly.sync.browser.Marks
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Known
import org.promptly.sync.browser.core.Suggest

/** Typing an address or a search, with what is offered above (or under) it. */
@Composable
fun TypePanel(first: String, private: Boolean, atTop: Boolean, onGo: (String) -> Unit, onTab: (Long) -> Unit, onClose: () -> Unit) {
    val l = look
    val context = LocalContext.current
    var text by remember { mutableStateOf(TextFieldValue(first, TextRange(0, first.length))) }
    var known by remember { mutableStateOf<List<Known>>(emptyList()) }
    var ideas by remember { mutableStateOf<List<String>>(emptyList()) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        focus.requestFocus()
        val tabs = Browser.book.side(private).filter { it.url != null && it.id != Browser.book.current }.map { Known(it.url!!, it.title, Known.From.TAB, last = it.seen, tab = it.id) }
        val marks = Marks.tree.pages.map { Known(it.url, it.title, Known.From.MARK) }
        known = tabs + marks
        Browser.io { Browser.store.known().let { h -> Browser.ui { known = tabs + marks + h } } }
    }
    val typed = text.text
    val untouched = typed == first
    // Only if it was turned on, never from a private tab, and never for what looks like an address.
    LaunchedEffect(typed) {
        ideas = emptyList()
        if (!Browser.settings.ideas || private || untouched || typed.isBlank() || '.' in typed || '/' in typed || ':' in typed) return@LaunchedEffect
        delay(180)
        Ideas.of(typed) { ideas = it }
    }
    val found = remember(typed, known, untouched) { if (untouched) emptyList() else Suggest.of(typed, known, Browser.now(), 6) }
    val go = { t: String -> Address.of(t, Browser.settings.engine)?.let(onGo) ?: onClose() }

    val list = @Composable { modifier: Modifier ->
        LazyColumn(modifier.fillMaxWidth(), reverseLayout = !atTop) {
            if (untouched && first.isNotEmpty()) item {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
                    Act("Copy", Modifier.weight(1f)) {
                        org.promptly.sync.browser.Clips.copy(context, Browser.book.tab?.url ?: first)
                        onClose()
                    }
                    Spacer(Modifier.size(8.dp))
                    Act("Share", Modifier.weight(1f)) {
                        org.promptly.sync.browser.Clips.share(context, Browser.book.tab?.url ?: first, Browser.book.tab?.title)
                        onClose()
                    }
                }
            }
            if (!untouched && typed.isNotBlank()) {
                val address = Address.of(typed, Browser.settings.engine)
                item {
                    val search = Address.searched(address) != null
                    Line(typed.trim(), icon = if (search) Icons.Search else Icons.Globe, text = if (search) "Search ${Browser.settings.engine.title}" else "Open this address") { go(typed) }
                }
            }
            items(found, key = { it.url + it.from }) { k ->
                Line(
                    k.title.ifEmpty { Address.name(k.url) }, text = when (k.from) {
                        Known.From.TAB -> "Open tab · ${Address.name(k.url)}"
                        Known.From.MARK -> "Bookmark · ${Address.name(k.url)}"
                        Known.From.HISTORY -> k.url.substringAfter("://").removePrefix("www.").trimEnd('/').take(90)
                    },
                    lead = { SiteIcon(k.url, 22.dp) },
                    end = { Press(Icons.Fill, "Put it in the box", tint = l.muted, size = 18.dp) { text = TextFieldValue(k.url, TextRange(k.url.length)) } },
                ) { if (k.tab != null) onTab(k.tab) else onGo(k.url) }
            }
            items(ideas, key = { "idea $it" }) { i -> Line(i, icon = Icons.Search) { onGo(Browser.settings.engine.url + java.net.URLEncoder.encode(i, "UTF-8")) } }
        }
    }
    val box = @Composable {
        Row(Modifier.fillMaxWidth().height(56.dp).background(l.surface).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Press(Icons.ArrowLeft, "Cancel", onClick = onClose)
            Row(Modifier.weight(1f).height(44.dp).clip(RoundedCornerShape(22.dp)).background(l.raised).padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    if (typed.isEmpty()) Words("Search or type an address", color = l.muted, lines = 1)
                    BasicTextField(
                        text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus), textStyle = Type.body.copy(color = l.text), singleLine = true, cursorBrush = SolidColor(l.accent),
                        keyboardOptions = KeyboardOptions(
                            KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go,
                            // The keyboard learns nothing from a private tab.
                            platformImeOptions = if (private) PlatformImeOptions("flagNoPersonalizedLearning") else null,
                        ),
                        keyboardActions = KeyboardActions(onGo = { go(typed) }),
                    )
                }
                if (typed.isNotEmpty()) Press(Icons.Close, "Clear", tint = l.muted, size = 18.dp) { text = TextFieldValue("") }
            }
            Spacer(Modifier.size(8.dp))
        }
    }
    Column(Modifier.fillMaxSize().background(l.bg).windowInsetsPadding(WindowInsets.statusBars).windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))) {
        if (atTop) box()
        list(Modifier.weight(1f))
        if (!atTop) box()
    }
}
