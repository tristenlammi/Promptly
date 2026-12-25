package org.promptly.sync.browser

import android.content.Intent
import android.net.Uri
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.Autocomplete
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PromptDelegate
import org.mozilla.geckoview.GeckoSession.PromptDelegate.PromptResponse
import org.promptly.sync.browser.core.Address

/** The engine's questions, turned into ours. */
class Prompts(private val page: Page) : PromptDelegate {
    private val who: String get() = Address.name(page.url).ifEmpty { "This page" }

    /** Shows ours, and takes it away again if the page stops waiting for it. */
    private fun ask(from: PromptDelegate.BasePrompt, make: ((PromptResponse) -> Unit) -> Prompt): GeckoResult<PromptResponse> {
        val r = GeckoResult<PromptResponse>()
        val p = make { answer -> r.complete(answer) }
        from.delegate = object : PromptDelegate.PromptInstanceDelegate {
            override fun onPromptDismiss(prompt: PromptDelegate.BasePrompt) = p.dismiss()
        }
        Browser.ask(p)
        return r
    }

    private fun yes(on: Boolean) = if (on) AllowOrDeny.ALLOW else AllowOrDeny.DENY

    override fun onAlertPrompt(session: GeckoSession, prompt: PromptDelegate.AlertPrompt) = ask(prompt) { done ->
        Prompt.Question(page, "$who says", prompt.message.orEmpty(), "OK", null) { done(prompt.dismiss()) }
    }

    override fun onButtonPrompt(session: GeckoSession, prompt: PromptDelegate.ButtonPrompt) = ask(prompt) { done ->
        Prompt.Question(page, "$who asks", prompt.message.orEmpty(), "OK", "Cancel") {
            done(prompt.confirm(if (it) PromptDelegate.ButtonPrompt.Type.POSITIVE else PromptDelegate.ButtonPrompt.Type.NEGATIVE))
        }
    }

    override fun onTextPrompt(session: GeckoSession, prompt: PromptDelegate.TextPrompt) = ask(prompt) { done ->
        Prompt.Text(page, "$who asks", prompt.message.orEmpty(), prompt.defaultValue.orEmpty()) { done(if (it == null) prompt.dismiss() else prompt.confirm(it)) }
    }

    override fun onBeforeUnloadPrompt(session: GeckoSession, prompt: PromptDelegate.BeforeUnloadPrompt) = ask(prompt) { done ->
        Prompt.Question(page, "Leave this page?", "What you typed here may not be kept.", "Leave", "Stay", danger = true) { done(prompt.confirm(yes(it))) }
    }

    override fun onRepostConfirmPrompt(session: GeckoSession, prompt: PromptDelegate.RepostConfirmPrompt) = ask(prompt) { done ->
        Prompt.Question(page, "Send it again?", "Loading this page again sends what you filled in a second time.", "Send again", "Cancel") { done(prompt.confirm(yes(it))) }
    }

    override fun onFolderUploadPrompt(session: GeckoSession, prompt: PromptDelegate.FolderUploadPrompt) = ask(prompt) { done ->
        Prompt.Question(page, "Upload the whole folder?", "$who gets every file in “${prompt.directoryName.orEmpty()}”.", "Upload", "Cancel") { done(prompt.confirm(yes(it))) }
    }

    override fun onAuthPrompt(session: GeckoSession, prompt: PromptDelegate.AuthPrompt) = ask(prompt) { done ->
        val o = prompt.authOptions
        val only = o.flags and PromptDelegate.AuthPrompt.AuthOptions.Flags.ONLY_PASSWORD != 0
        val again = o.flags and PromptDelegate.AuthPrompt.AuthOptions.Flags.PREVIOUS_FAILED != 0
        Prompt.Login(
            page, Address.name(o.uri).ifEmpty { who }, if (again) "That wasn't right. Try again." else "", o.username.orEmpty(), only,
            open = o.level == PromptDelegate.AuthPrompt.AuthOptions.Level.NONE,
        ) { a -> done(if (a == null) prompt.dismiss() else if (only) prompt.confirm(a.second) else prompt.confirm(a.first, a.second)) }
    }

    override fun onChoicePrompt(session: GeckoSession, prompt: PromptDelegate.ChoicePrompt) = ask(prompt) { done ->
        val many = prompt.type == PromptDelegate.ChoicePrompt.Type.MULTIPLE
        Prompt.Choice(page, prompt.title.orEmpty().ifEmpty { prompt.message.orEmpty() }, many, prompt.type == PromptDelegate.ChoicePrompt.Type.MENU, prompt.choices.toList()) { ids ->
            done(if (ids == null) prompt.dismiss() else if (many) prompt.confirm(ids.toTypedArray()) else prompt.confirm(ids.first()))
        }
    }

    override fun onColorPrompt(session: GeckoSession, prompt: PromptDelegate.ColorPrompt) = ask(prompt) { done ->
        Prompt.Color(page, prompt.defaultValue.orEmpty(), prompt.predefinedValues?.toList().orEmpty()) { done(if (it == null) prompt.dismiss() else prompt.confirm(it)) }
    }

    override fun onDateTimePrompt(session: GeckoSession, prompt: PromptDelegate.DateTimePrompt): GeckoResult<PromptResponse> {
        val screen = Browser.screen ?: return GeckoResult.fromValue(prompt.dismiss())
        val r = GeckoResult<PromptResponse>()
        screen.dateTime(prompt) { r.complete(if (it == null) prompt.dismiss() else prompt.confirm(it)) }
        return r
    }

    override fun onFilePrompt(session: GeckoSession, prompt: PromptDelegate.FilePrompt): GeckoResult<PromptResponse> {
        val screen = Browser.screen ?: return GeckoResult.fromValue(prompt.dismiss())
        val r = GeckoResult<PromptResponse>()
        screen.pick(page, prompt) { files ->
            r.complete(
                when {
                    files.isEmpty() -> prompt.dismiss()
                    prompt.type == PromptDelegate.FilePrompt.Type.MULTIPLE -> prompt.confirm(Browser.app, files.toTypedArray())
                    else -> prompt.confirm(Browser.app, files.first())
                },
            )
        }
        return r
    }

    override fun onPopupPrompt(session: GeckoSession, prompt: PromptDelegate.PopupPrompt): GeckoResult<PromptResponse> {
        // A window nobody asked for is not opened, and doesn't get a question either: a line
        // that goes by itself is enough.
        val to = prompt.targetUri
        Browser.screen?.say("Pop-up blocked", if (to != null && Address.ordinary(to)) "Open" else null) { if (to != null) Browser.open(to, opener = page.id) }
        return GeckoResult.fromValue(prompt.confirm(AllowOrDeny.DENY))
    }

    override fun onRedirectPrompt(session: GeckoSession, prompt: PromptDelegate.RedirectPrompt): GeckoResult<PromptResponse> = GeckoResult.fromValue(prompt.confirm(AllowOrDeny.DENY))

    override fun onSharePrompt(session: GeckoSession, prompt: PromptDelegate.SharePrompt): GeckoResult<PromptResponse> {
        val text = listOfNotNull(prompt.text, prompt.uri).joinToString("\n")
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).putExtra(Intent.EXTRA_SUBJECT, prompt.title)
        val ok = runCatching { Browser.app.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
        return GeckoResult.fromValue(prompt.confirm(if (ok) PromptDelegate.SharePrompt.Result.SUCCESS else PromptDelegate.SharePrompt.Result.FAILURE))
    }

    override fun onWebAuthnRelatedOriginPrompt(session: GeckoSession, prompt: PromptDelegate.WebAuthnRelatedOriginPrompt) = ask(prompt) { done ->
        val site = Address.name(prompt.origin).ifEmpty { who }
        Prompt.Question(page, if (prompt.isCreate) "Make a passkey for ${prompt.rpId}?" else "Use a passkey of ${prompt.rpId}?", "$site says it belongs to ${prompt.rpId}.", "Continue", "Cancel") { done(prompt.confirm(yes(it))) }
    }

    // Logins, cards and addresses are for Promptly Passwords, through Android, not for the engine.
    override fun onLoginSave(session: GeckoSession, r: PromptDelegate.AutocompleteRequest<Autocomplete.LoginSaveOption>): GeckoResult<PromptResponse> = GeckoResult.fromValue(r.dismiss())
    override fun onAddressSave(session: GeckoSession, r: PromptDelegate.AutocompleteRequest<Autocomplete.AddressSaveOption>): GeckoResult<PromptResponse> = GeckoResult.fromValue(r.dismiss())
    override fun onCreditCardSave(session: GeckoSession, r: PromptDelegate.AutocompleteRequest<Autocomplete.CreditCardSaveOption>): GeckoResult<PromptResponse> = GeckoResult.fromValue(r.dismiss())
}

/** Links that other apps open. */
object Away {
    fun ask(page: Page, to: org.promptly.sync.browser.core.Beyond.App) {
        val open = Intent(Intent.ACTION_VIEW, Uri.parse(to.uri)).addCategory(Intent.CATEGORY_BROWSABLE)
        if (to.uri.startsWith("tel:")) open.action = Intent.ACTION_DIAL
        if (to.uri.startsWith("mailto:") || to.uri.startsWith("sms")) open.action = Intent.ACTION_SENDTO
        to.pkg?.let { open.setPackage(it) }
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pm = Browser.app.packageManager
        val found = pm.resolveActivity(open, 0)
        if (found == null) {
            val back = to.fallback
            if (back != null) return page.load(back)
            if (to.pkg != null) return ask(page, to.copy(uri = "market://details?id=${to.pkg}", pkg = null, what = "open the app store"))
            Browser.screen?.say("No app on this phone opens that link")
            return
        }
        val app = found.takeIf { it.activityInfo.packageName != "android" }?.loadLabel(pm)?.toString()
        Browser.ask(Prompt.App(page, to, app) { yes ->
            if (yes) runCatching { Browser.app.startActivity(open) }.onFailure { Browser.screen?.say("That app didn't open") }
            else to.fallback?.takeIf { page.web.not() }?.let { page.load(it) }
        })
    }
}
