package org.promptly.sync.browser

import android.net.ConnectivityManager
import android.net.NetworkCapabilities

object Line {
    fun online(): Boolean = runCatching {
        val c = Browser.app.getSystemService(ConnectivityManager::class.java)
        c.getNetworkCapabilities(c.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    }.getOrDefault(true)
}
