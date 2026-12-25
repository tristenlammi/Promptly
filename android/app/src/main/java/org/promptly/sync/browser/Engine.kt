package org.promptly.sync.browser

import android.content.Context
import android.util.Log
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.ContentBlocking
import org.mozilla.geckoview.GeckoPreferenceController
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebExtensionController
import org.promptly.sync.BuildConfig

/** The web engine (GeckoView). It is only ever loaded here, in the browser's own process, the
 *  first time a page is needed: photo backup, calls and the rest of the app never touch it. */
object Engine {
    private const val TAG = "PromptlyBrowser"

    @Volatile
    private var made: GeckoRuntime? = null

    val running: Boolean get() = made != null

    /** What Firefox would send or fetch for Mozilla's own use. None of it is needed to browse. */
    private val QUIET = mapOf<String, Any>(
        "toolkit.telemetry.enabled" to false,
        "toolkit.telemetry.unified" to false,
        "toolkit.telemetry.server" to "",
        "toolkit.telemetry.archive.enabled" to false,
        "telemetry.fog.test.localhost_port" to -1,
        "datareporting.healthreport.uploadEnabled" to false,
        "datareporting.policy.dataSubmissionEnabled" to false,
        "browser.ping-centre.telemetry" to false,
        "security.protectionspopup.recordEventTelemetry" to false,
        "app.normandy.enabled" to false,
        "app.shield.optoutstudies.enabled" to false,
        "nimbus.rollouts.enabled" to false,
        "browser.safebrowsing.provider.google4.dataSharing.enabled" to false,
        "browser.safebrowsing.provider.google5.dataSharing.enabled" to false,
        "browser.safebrowsing.downloads.remote.enabled" to false,
        // "Is this Wi-Fi's sign-in page in the way?": asks a Mozilla address. Android has its own.
        "network.captive-portal-service.enabled" to false,
        "network.connectivity-service.enabled" to false,
        // Web push goes through Mozilla's server, and would hold a line open to it all the time.
        "dom.push.enabled" to false,
        "dom.push.connection.enabled" to false,
        // Add-on suggestions and usage counts.
        "extensions.getAddons.cache.enabled" to false,
        "extensions.getAddons.showPane" to false,
        // Only add-ons Mozilla signed. The engine leaves this off for apps that embed it.
        "xpinstall.signatures.required" to true,
        "browser.region.network.url" to "",
        "browser.region.update.enabled" to false,
        "browser.translations.automaticallyPopup" to false,
        // Pages it guesses you will open are not looked up or fetched ahead.
        "network.dns.disablePrefetch" to true,
        "network.prefetch-next" to false,
        "network.predictor.enabled" to false,
        "browser.send_pings" to false,
        "beacon.enabled" to true,
    )

    /** On the main thread. The first time it takes a moment, so the screen is drawn before. */
    fun start(context: Context): GeckoRuntime {
        made?.let { return it }
        val app = context.applicationContext
        val prefs = Browser.settings
        val began = System.nanoTime()
        val blocking = ContentBlocking.Settings.Builder()
            .enhancedTrackingProtectionLevel(ContentBlocking.EtpLevel.STRICT)
            .enhancedTrackingProtectionCategory(ContentBlocking.EtpCategory.STRICT)
            // All of strict but its "content" list: that one stops the hosts shops and newspapers keep
            // their pictures on (cdn.shopify.com). What tracks on them, uBlock Origin stops by its address.
            .antiTracking(ContentBlocking.AntiTracking.STRICT and ContentBlocking.AntiTracking.CONTENT.inv())
            .strictSocialTrackingProtection(true)
            .cookieBehavior(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
            .cookieBehaviorPrivateMode(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
            .cookiePurging(true)
            .emailTrackerBlockingPrivateMode(true)
            .queryParameterStrippingEnabled(true)
            .queryParameterStrippingPrivateBrowsingEnabled(true)
            .allowListBaselineTrackingProtection(true)
            .safeBrowsing(if (prefs.safe) ContentBlocking.SafeBrowsing.DEFAULT else ContentBlocking.SafeBrowsing.NONE)
            .build()
        val settings = GeckoRuntimeSettings.Builder()
            .contentBlocking(blocking)
            .globalPrivacyControlEnabled(true)
            .aboutConfigEnabled(false)
            .remoteDebuggingEnabled(BuildConfig.DEBUG)
            .consoleOutput(false)
            .debugLogging(false)
            .extensionsProcessEnabled(true)
            .extensionsWebAPIEnabled(false)
            // Passwords does the filling, through Android.
            .loginAutofillEnabled(false)
            .automaticFontSizeAdjustment(false)
            .fontSizeFactor(prefs.textSize)
            .fontInflation(false)
            .forceUserScalableEnabled(prefs.zoomAnywhere)
            .preferredColorScheme(prefs.scheme)
            .webManifest(true)
            .lowMemoryDetection(true)
            .translationsOfferPopup(false)
            .locales(app.resources.configuration.locales.let { l -> Array(l.size()) { l[it].toLanguageTag() } })
            .build()
        val runtime = GeckoRuntime.create(app, settings)
        made = runtime
        QUIET.forEach { (k, v) ->
            when (v) {
                is Boolean -> GeckoPreferenceController.setGeckoPref(k, v, GeckoPreferenceController.PREF_BRANCH_USER)
                is Int -> GeckoPreferenceController.setGeckoPref(k, v, GeckoPreferenceController.PREF_BRANCH_USER)
                is String -> GeckoPreferenceController.setGeckoPref(k, v, GeckoPreferenceController.PREF_BRANCH_USER)
            }
        }
        runtime.webExtensionController.setPromptDelegate(object : WebExtensionController.PromptDelegate {
            // Only the add-on this app installs itself. A web page can't bring one of its own.
            override fun onInstallPromptRequest(extension: WebExtension, permissions: Array<String>, origins: Array<String>, dataCollection: Array<String>): GeckoResult<WebExtension.PermissionPromptResponse> {
                val ours = extension.id == Shield.ID
                return GeckoResult.fromValue(WebExtension.PermissionPromptResponse(ours, ours, false))
            }

            override fun onUpdatePrompt(extension: WebExtension, permissions: Array<String>, origins: Array<String>, dataCollection: Array<String>): GeckoResult<AllowOrDeny> =
                if (extension.id == Shield.ID) GeckoResult.allow() else GeckoResult.deny()

            override fun onOptionalPrompt(extension: WebExtension, permissions: Array<String>, origins: Array<String>, dataCollection: Array<String>): GeckoResult<AllowOrDeny> = GeckoResult.deny()
        })
        Log.i(TAG, "engine made in ${(System.nanoTime() - began) / 1_000_000} ms")
        return runtime
    }

    /** The one there is, if there is one. */
    fun ifRunning(): GeckoRuntime? = made
}
