package org.promptly.sync.browser

import org.mozilla.geckoview.GeckoSession.PromptDelegate.ChoicePrompt
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.Beyond

/** What a page wants to know from the person. Shown one at a time, over the page it's from. */
sealed class Prompt(val page: Page?) {
    /** Whoever asked hears back exactly once, whatever happens to the question. */
    private var over = false
    protected fun once(run: () -> Unit) {
        if (over) return
        over = true
        Browser.prompts.remove(this)
        run()
    }

    /** Put away without an answer, or its tab was closed. */
    abstract fun dismiss()

    class Question(page: Page?, val title: String, val text: String, val yes: String, val no: String?, val danger: Boolean = false, private val done: (Boolean) -> Unit) : Prompt(page) {
        fun answer(yes: Boolean) = once { done(yes) }
        override fun dismiss() = answer(false)
    }

    class Text(page: Page?, val title: String, val text: String, val value: String, private val done: (String?) -> Unit) : Prompt(page) {
        fun answer(value: String?) = once { done(value) }
        override fun dismiss() = answer(null)
    }

    class Login(page: Page?, val host: String, val text: String, val user: String, val onlyPassword: Boolean, val open: Boolean, private val done: (Pair<String, String>?) -> Unit) : Prompt(page) {
        fun answer(value: Pair<String, String>?) = once { done(value) }
        override fun dismiss() = answer(null)
    }

    class Choice(page: Page?, val title: String, val many: Boolean, val menu: Boolean, val choices: List<ChoicePrompt.Choice>, private val done: (List<String>?) -> Unit) : Prompt(page) {
        fun answer(ids: List<String>?) = once { done(ids) }
        override fun dismiss() = answer(null)
    }

    /** "example.org wants to use your camera and microphone". */
    class Permission(page: Page?, val site: String, val asks: List<Ask>, val keep: Boolean, private val done: (Boolean, Boolean) -> Unit) : Prompt(page) {
        fun answer(yes: Boolean, always: Boolean) = once { done(yes, always) }
        override fun dismiss() = answer(false, false)
    }

    /** A link that another app opens. */
    class App(page: Page?, val beyond: Beyond.App, val app: String?, private val done: (Boolean) -> Unit) : Prompt(page) {
        fun answer(yes: Boolean) = once { done(yes) }
        override fun dismiss() = answer(false)
    }

    class Color(page: Page?, val value: String, val some: List<String>, private val done: (String?) -> Unit) : Prompt(page) {
        fun answer(value: String?) = once { done(value) }
        override fun dismiss() = answer(null)
    }

    /** "Save invoice.pdf, 2.1 MB?" */
    class Download(page: Page?, val name: String, val size: Long, val host: String, private val done: (String?) -> Unit) : Prompt(page) {
        fun answer(name: String?) = once { done(name) }
        override fun dismiss() = answer(null)
    }
}
