package org.promptly.sync.browser

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.promptly.sync.browser.core.SearchEngine
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/** Search ideas while typing. Off until it's turned on in Settings, which says what it sends. */
object Ideas {
    private val http by lazy { OkHttpClient.Builder().callTimeout(3, TimeUnit.SECONDS).build() }
    private var last: Call? = null

    private fun url(engine: SearchEngine, words: String): String? {
        val q = URLEncoder.encode(words, "UTF-8")
        return when (engine) {
            SearchEngine.GOOGLE -> "https://suggestqueries.google.com/complete/search?client=firefox&q=$q"
            SearchEngine.DUCKDUCKGO -> "https://duckduckgo.com/ac/?type=list&q=$q"
            SearchEngine.ECOSIA -> "https://ac.ecosia.org/autocomplete?type=list&q=$q"
            SearchEngine.BRAVE -> "https://search.brave.com/api/suggest?q=$q"
            SearchEngine.BING -> "https://www.bing.com/osjson.aspx?query=$q"
            SearchEngine.STARTPAGE -> null
        }
    }

    fun of(words: String, done: (List<String>) -> Unit) {
        last?.cancel()
        val url = url(Browser.settings.engine, words.take(200)) ?: return
        val call = http.newCall(Request.Builder().url(url).build())
        last = call
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = Unit

            override fun onResponse(call: Call, response: Response) {
                val list = runCatching {
                    response.use { r ->
                        val a = JSONArray(r.body.string()).getJSONArray(1)
                        List(minOf(a.length(), 5)) { a.getString(it) }.distinct()
                    }
                }.getOrDefault(emptyList())
                if (list.isNotEmpty()) Browser.ui { if (last === call) done(list) }
            }
        })
    }
}

object Clips {
    fun copy(context: Context, text: String) {
        val clip = ClipData.newPlainText("", text)
        // Out of a private tab, the keyboard shows no preview of it.
        if (Browser.book.tab?.private == true) clip.description.extras = android.os.PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
        if (android.os.Build.VERSION.SDK_INT < 33) Browser.screen?.say("Copied")
    }

    fun share(context: Context, url: String, title: String?) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url).putExtra(Intent.EXTRA_SUBJECT, title)
        runCatching { context.startActivity(Intent.createChooser(send, null)) }
    }
}
