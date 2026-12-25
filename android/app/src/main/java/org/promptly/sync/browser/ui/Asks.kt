package org.promptly.sync.browser.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import org.mozilla.geckoview.GeckoSession.PromptDelegate.ChoicePrompt.Choice
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Prompt
import org.promptly.sync.browser.core.Ask

/** The first question of the page in front, if it has one and [pages] is true, or the browser's own. */
@Composable
fun Asks(pages: Boolean) {
    val p = Browser.prompts.firstOrNull { it.page == null || pages && it.page.id == Browser.book.current } ?: return
    key(p) {
        // A tap beside a question is a slip, not an answer.
        Dialog({ p.dismiss() }, DialogProperties(dismissOnClickOutside = p is Prompt.Choice, usePlatformDefaultWidth = false)) {
            Card(Modifier.padding(24.dp).widthIn(max = 420.dp).fillMaxWidth()) {
                Column(Modifier.padding(20.dp)) {
                    when (p) {
                        is Prompt.Question -> Question(p)
                        is Prompt.Text -> TextAsk(p)
                        is Prompt.Login -> Login(p)
                        is Prompt.Choice -> Choices(p)
                        is Prompt.Permission -> Permission(p)
                        is Prompt.App -> AppAsk(p)
                        is Prompt.Download -> DownloadAsk(p)
                        is Prompt.Color -> ColorAsk(p)
                    }
                }
            }
        }
    }
}

@Composable
private fun Buttons(yes: String, no: String?, risk: Boolean = false, onNo: () -> Unit, onYes: () -> Unit) {
    Spacer(Modifier.height(20.dp))
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        if (no != null) Act(no, Modifier.weight(1f), onClick = onNo)
        Act(yes, Modifier.weight(1f), if (risk) Kind.RISK else Kind.MAIN, onClick = onYes)
    }
}

@Composable
private fun Said(text: String) {
    if (text.isEmpty()) return
    Spacer(Modifier.height(8.dp))
    // What a page says can be as long as it likes.
    Column(Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState())) { Words(text.take(4000), color = look.muted) }
}

@Composable
private fun Question(p: Prompt.Question) {
    Words(p.title, Type.head)
    Said(p.text)
    Buttons(p.yes, p.no, p.danger, { p.answer(false) }) { p.answer(true) }
}

@Composable
fun Field(value: String, hint: String, modifier: Modifier = Modifier, secret: Boolean = false, focus: FocusRequester? = null, onChange: (String) -> Unit) {
    val l = look
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(l.raised).border(1.dp, l.line, RoundedCornerShape(12.dp)).padding(horizontal = 14.dp, vertical = 14.dp)) {
        if (value.isEmpty()) Words(hint, color = l.muted, lines = 1)
        BasicTextField(
            value, onChange, Modifier.fillMaxWidth().let { if (focus != null) it.focusRequester(focus) else it }.semantics { contentDescription = hint }, textStyle = Type.body.copy(color = l.text), singleLine = true, cursorBrush = SolidColor(l.accent),
            visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = if (secret) KeyboardOptions(keyboardType = KeyboardType.Password) else KeyboardOptions.Default,
        )
    }
}

@Composable
private fun TextAsk(p: Prompt.Text) {
    var v by remember { mutableStateOf(p.value) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Words(p.title, Type.head)
    Said(p.text)
    Spacer(Modifier.height(14.dp))
    Field(v, if (p.page == null) "Name" else "Answer", focus = focus) { v = it }
    Buttons("OK", "Cancel", onNo = { p.answer(null) }) { p.answer(v) }
}

@Composable
private fun Login(p: Prompt.Login) {
    var user by remember { mutableStateOf(p.user) }
    var pass by remember { mutableStateOf("") }
    Words("Sign in to ${p.host}", Type.head)
    Said(p.text)
    if (p.open) Said("This connection isn't private: the password can be read on the way.")
    Spacer(Modifier.height(14.dp))
    if (!p.onlyPassword) {
        Field(user, "Name") { user = it }
        Spacer(Modifier.height(8.dp))
    }
    Field(pass, "Password", secret = true) { pass = it }
    Buttons("Sign in", "Cancel", onNo = { p.answer(null) }) { p.answer(user to pass) }
}

@Composable
private fun Choices(p: Prompt.Choice) {
    var on by remember { mutableStateOf(flat(p.choices).filter { it.selected }.map { it.id }.toSet()) }
    if (p.title.isNotEmpty()) Words(p.title, Type.head, Modifier.padding(bottom = 8.dp))
    Column(Modifier.heightIn(max = 440.dp).verticalScroll(rememberScrollState())) {
        for (c in p.choices) Choose(c, 0, on, p.many) { id -> if (p.many) on = if (id in on) on - id else on + id else p.answer(listOf(id)) }
    }
    if (p.many) Buttons("Done", "Cancel", onNo = { p.answer(null) }) { p.answer(on.toList()) }
}

private fun flat(list: List<Choice>): List<Choice> = list.flatMap { c -> c.items?.toList()?.let(::flat) ?: listOf(c) }

@Composable
private fun Choose(c: Choice, depth: Int, on: Set<String>, many: Boolean, pick: (String) -> Unit) {
    val l = look
    val inside = c.items
    if (inside != null) {
        Words(c.label.orEmpty(), Type.tiny, Modifier.padding(top = 12.dp, bottom = 4.dp), l.muted)
        for (i in inside) Choose(i, depth + 1, on, many, pick)
        return
    }
    if (c.separator) return Spacer(Modifier.height(8.dp))
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(!c.disabled) { pick(c.id) }.heightIn(min = 48.dp).padding(start = (depth * 12).dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (many) Checkbox(c.id in on, null, Modifier.padding(end = 10.dp), colors = CheckboxDefaults.colors(checkedColor = l.accent))
        Words(c.label.orEmpty(), color = if (c.disabled) l.muted else l.text, modifier = Modifier.weight(1f))
        if (!many && c.id in on) Icon(Icons.Check, "Chosen", Modifier.size(20.dp), tint = l.accentText)
    }
}

@Composable
private fun Permission(p: Prompt.Permission) {
    var always by remember { mutableStateOf(p.keep) }
    val l = look
    Icon(iconOf(p.asks.first()), null, Modifier.size(28.dp), tint = l.accentText)
    Spacer(Modifier.height(12.dp))
    Words("${p.site} wants to ${p.asks.joinToString(" and ") { it.asks }}", Type.head)
    if (p.keep) Row(Modifier.padding(top = 10.dp).clip(RoundedCornerShape(10.dp)).clickable { always = !always }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(always, null, Modifier.padding(end = 10.dp), colors = CheckboxDefaults.colors(checkedColor = l.accent))
        Words("Remember for this site", color = l.muted)
    }
    Buttons("Allow", "Don't allow", onNo = { p.answer(false, always) }) { p.answer(true, always) }
}

fun iconOf(a: Ask) = when (a) {
    Ask.LOCATION -> Icons.Location
    Ask.NOTIFICATIONS -> Icons.Bell
    Ask.CAMERA -> Icons.Camera
    Ask.MICROPHONE -> Icons.Mic
    Ask.STORAGE -> Icons.Storage
    Ask.DEVICES -> Icons.Router
    Ask.PROTECTED -> Icons.Video
}

@Composable
private fun AppAsk(p: Prompt.App) {
    Words(if (p.app != null) "Open ${p.app}?" else "Open another app?", Type.head)
    Said("This page wants to ${p.beyond.what}.")
    Buttons("Open", "Stay here", onNo = { p.answer(false) }) { p.answer(true) }
}

@Composable
private fun DownloadAsk(p: Prompt.Download) {
    var name by remember { mutableStateOf(p.name) }
    val size = if (p.size > 0) android.text.format.Formatter.formatShortFileSize(Browser.app, p.size) else null
    Words("Download this file?", Type.head)
    Spacer(Modifier.height(14.dp))
    Field(name, "Name") { name = it }
    Said(listOfNotNull(size, p.host.ifEmpty { null }?.let { "from $it" }).joinToString(" "))
    if (name.endsWith(".apk", true)) Said("This installs an app. Only go on if you trust where it comes from.")
    Buttons("Download", "Cancel", onNo = { p.answer(null) }) { p.answer(name) }
}

@Composable
private fun ColorAsk(p: Prompt.Color) {
    var v by remember { mutableStateOf(p.value.takeIf { it.matches(HEX) } ?: "#000000") }
    val some = p.some.filter { it.matches(HEX) }.ifEmpty { listOf("#d93025", "#f29900", "#fbbc04", "#34a853", "#24c1e0", "#1a73e8", "#a142f4", "#f439a0", "#000000", "#5f6368", "#bdc1c6", "#ffffff") }
    Words("Choose a colour", Type.head)
    Spacer(Modifier.height(12.dp))
    for (row in some.take(24).chunked(6)) Row {
        for (c in row) Box(Modifier.size(48.dp).clip(CircleShape).clickable { v = c }.semantics { contentDescription = c }, contentAlignment = Alignment.Center) {
            Box(Modifier.size(if (v.equals(c, true)) 38.dp else 28.dp).clip(CircleShape).background(hex(c)).border(1.dp, look.line, CircleShape))
        }
    }
    Spacer(Modifier.height(10.dp))
    Field(v, "#rrggbb") { v = it }
    Buttons("Choose", "Cancel", onNo = { p.answer(null) }) { p.answer(v.takeIf { it.matches(HEX) }) }
}

private val HEX = Regex("#[0-9a-fA-F]{6}")
private fun hex(s: String) = Color(0xFF000000 or s.drop(1).toLong(16))
