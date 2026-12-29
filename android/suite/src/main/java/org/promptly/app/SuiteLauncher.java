package org.promptly.app;

import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

import java.io.File;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

import java.lang.reflect.Field;

/**
 * One home-screen icon: opens the saved server at this launcher's path
 * (its {@code org.promptly.app.PATH} meta-data) as a Trusted Web Activity —
 * Promptly full screen in Chrome. Before a server is set up, it goes to
 * {@link SetupActivity} first and comes back here after.
 *
 * <p>A launcher with a native screen for no signal ({@link #offlineActivity()}, P Maps'
 * offline map) opens that instead when the phone has no working connection and
 * something to show offline, rather than a web page that can't load.
 *
 * <p>A launcher whose app starts on a native screen ({@link #nativeFirst()}, P Maps'
 * Drive map) opens that when its icon is tapped. Anything that asks for a page
 * (a place another app sent, a widget, "more" on the native screen) still gets the page.
 *
 * <p>A widget opens a page of the app instead ({@link #EXTRA_URL_PATH}: an
 * event, a task), in the app's own task. Only a path on the saved server is
 * taken ({@link #safePath}), never another site.
 */
public class SuiteLauncher extends LauncherActivity {
    /** Open the web app even if the phone says there's no connection (the offline
     *  screen's own "Open P Maps on the web"). */
    static final String EXTRA_ONLINE = "org.promptly.app.ONLINE";

    /** Notes widgets: a path on the saved server to open instead of the launcher's own ("/calendar?event=…"). */
    public static final String EXTRA_URL_PATH = "org.promptly.app.URL_PATH";
    /** Told to the widgets (org.promptly.sync.widgets.WidgetEvents): refresh in a little while. */
    static final String ACTION_LAUNCHED = "org.promptly.app.action.LAUNCHED";
    private static final String WIDGET_EVENTS = "org.promptly.sync.widgets.WidgetEvents";

    /** Told to the native screen: it was opened by a tap on the icon. */
    static final String EXTRA_FROM_ICON = "org.promptly.app.FROM_ICON";

    private boolean offlineInstead;
    private boolean nativeInstead;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        offlineInstead = Server.get(this) != null && offlineActivity() != null
                && (getIntent() == null || !getIntent().getBooleanExtra(EXTRA_ONLINE, false))
                && !online() && hasOfflineData();
        nativeInstead = !offlineInstead && Server.get(this) != null && nativeFirst()
                && offlineActivity() != null && iconTap(getIntent());
        super.onCreate(savedInstanceState);
        if (Server.get(this) == null) {
            startActivity(new Intent(this, SetupActivity.class)
                    .putExtra(SetupActivity.EXTRA_THEN, getComponentName().getClassName()));
            finish();
            return;
        } else if (offlineInstead) {
            Intent offline = new Intent(Intent.ACTION_VIEW).setClassName(getPackageName(), offlineActivity());
            String asked = getIntent() == null ? null : getIntent().getStringExtra(EXTRA_PATH);
            if (asked != null) offline.putExtra(EXTRA_PATH, asked);
            startActivity(offline);
            finish();
        } else if (nativeInstead) {
            startActivity(new Intent(Intent.ACTION_VIEW).setClassName(getPackageName(), offlineActivity())
                    .putExtra(EXTRA_FROM_ICON, true));
            finish();
        } else {
            startPageLocation();
        }
        // The widgets refresh a couple of minutes after an app is opened (by then
        // you're likely back on the home screen). An explicit broadcast to our own
        // receiver; nothing happens when there are no widgets.
        try {
            sendBroadcast(new Intent(ACTION_LAUNCHED).setClassName(getPackageName(), WIDGET_EVENTS));
        } catch (RuntimeException ignored) {
            // The widgets aren't in this build: nothing to tell.
        }
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        return Server.get(this) != null && !offlineInstead && !nativeInstead;
    }

    /** Whether a tap on this launcher's icon opens its native screen
     *  ({@link #offlineActivity()}) rather than the web page. */
    protected boolean nativeFirst() {
        return false;
    }

    /** A plain tap on the icon: nobody asked for a page, a place or a share. */
    private static boolean iconTap(Intent intent) {
        return intent != null && Intent.ACTION_MAIN.equals(intent.getAction()) && intent.getData() == null
                && !intent.hasExtra(EXTRA_PATH) && !intent.hasExtra(EXTRA_URL_PATH)
                && !intent.getBooleanExtra(EXTRA_ONLINE, false);
    }

    /** The native screen (a class in the app module, named as a string: this module can't
     *  see it) to open with no connection, or null for none. */
    protected String offlineActivity() {
        return null;
    }

    /** Whether the phone has a connection Android has checked reaches the internet. */
    private boolean online() {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm == null) return true;
        Network network = cm.getActiveNetwork();
        NetworkCapabilities caps = network == null ? null : cm.getNetworkCapabilities(network);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
    }

    /** P Maps' offline data, laid out by the app module's OfflineStore and TripCache:
     *  a downloaded square's map, or this week's trip maps. */
    private boolean hasOfflineData() {
        File root = new File(getFilesDir(), "maps-offline");
        File[] cells = new File(root, "cells").listFiles();
        if (cells != null) {
            for (File cell : cells) {
                if (new File(cell, "map.pmtiles").isFile()) return true;
            }
        }
        String[] trips = new File(root, "trips").list();
        return trips != null && trips.length > 0;
    }

    /** A path on your server to open instead of this launcher's own, e.g. P Maps
     *  showing a place another app sent ("/maps?to=…"). Only ever a path: the
     *  server is always the one you set up. */
    static final String EXTRA_PATH = "org.promptly.app.OPEN_PATH";

    /**
     * {@code path} if it's a path on this server — starts with one "/", no
     * backslash (browsers read "/\evil" as "//evil"), no spaces or control
     * characters, not absurdly long — else null.
     */
    public static String safePath(String path) {
        if (path == null || path.isEmpty() || path.length() > 2000) return null;
        if (path.charAt(0) != '/' || path.startsWith("//")) return null;
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (c == '\\' || c <= ' ' || c == 0x7f) return null;
        }
        return path;
    }

    // ---- This phone's GPS for the map page ---------------------------------------
    // Chrome only passes a page's location request to this app once Google has
    // verified the app against the server; where it can't, the page never learns
    // where you are. The app module's PageLocationService hands the position over
    // by way of your own server instead. The page proves it's the one this app
    // opened with a random key, given to it in the address's fragment (which never
    // reaches a server).

    private static final String PAGE_LOCATION_SERVICE = "org.promptly.sync.maps.PageLocationService";
    private static final String PAGE_LOCATION_KEY = "page_location_key";
    private static final String PAGE_LOCATION_USED = "page_location_used";

    /** The key this phone's pages are opened with: random, made once (PageLocationService.key makes the same). */
    private String pageLocationKey() {
        android.content.SharedPreferences p = getSharedPreferences("promptly", MODE_PRIVATE);
        String key = p.getString(PAGE_LOCATION_KEY, null);
        if (key == null) {
            byte[] raw = new byte[32];
            new java.security.SecureRandom().nextBytes(raw);
            key = android.util.Base64.encodeToString(raw,
                    android.util.Base64.URL_SAFE | android.util.Base64.NO_PADDING | android.util.Base64.NO_WRAP);
            p.edit().putString(PAGE_LOCATION_KEY, key).apply();
        }
        return key;
    }

    /** Opening a map page on a phone where the page has needed the app's GPS before:
     *  have it ready. It does nothing unless the page asks, and ends within a minute
     *  if it doesn't. Now, while this screen is showing, is the only time Android
     *  lets it start. */
    private void startPageLocation() {
        try {
            if (!launchPath().startsWith("/maps")) return;
            if (!getSharedPreferences("promptly", MODE_PRIVATE).getBoolean(PAGE_LOCATION_USED, false)) return;
            if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                    && checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
            startForegroundService(new Intent().setClassName(getPackageName(), PAGE_LOCATION_SERVICE));
        } catch (RuntimeException e) {
            // Not in this build, or Android said no: the page's own button can still ask.
            Log.w("SuiteLauncher", "Couldn't ready the map page's location", e);
        }
    }

    @Override
    protected Uri getLaunchingUrl() {
        String path = launchPath();
        String sep = path.contains("?") ? "&" : "?";
        // caps=voice: this app can hold a voice channel in the background
        // (the page hands Join over to it, frontend/src/rtc/voice/androidApp.ts).
        // calls: this app rings DM calls itself, full screen (Calls WP-D3), so the
        // page gives its rings the answer token and leaves the ringing to it.
        // rest: a rest between sets can be handed to the Clock without a connection
        // callout: Call / Video call on the page hands the call to this app too
        // (promptly://call/start, Calls WP-D5), with the phone's own camera.
        // sound: this app has a sound picker for a voice channel it holds
        // (promptly://voice/sound), so the channel page shows its Sound button.
        // np: this app shows Promptly's notifications itself (the app module's push
        // package), so the page keeps Chrome's own quiet on this phone. Its value says
        // which registration (the SHA-256 of its push address), nothing more.
        // #pl: the map page's key for this phone's GPS (above), after any fragment
        // the path already has.
        // camera: this app has the Rooms camera (promptly://rooms/camera), so the camera
        // button in a conversation opens it and not the page's own.
        // watch: this app reads Health Connect (promptly://health/watch), so Health offers it.
        // projects: P Projects has its icon on this phone, so Promptly's own pages have no
        // switch to it.
        String query = sep + "source=android&caps=voice,calls,callout,sound,camera,rest" + (projectsOn() ? ",projects" : "") + (watchHere() ? ",watch" : "") + nativePush();
        String frag = "pl=" + pageLocationKey();
        int hash = path.indexOf('#');
        String url = hash < 0
                ? path + query + "#" + frag
                : path.substring(0, hash) + query + path.substring(hash) + "&" + frag;
        return Uri.parse(Server.get(this) + url);
    }

    /** Whether P Projects is one of the icons on this phone (Choose apps can turn it off). */
    private boolean projectsOn() {
        try {
            return getPackageManager().getActivityInfo(new android.content.ComponentName(this, ProjectsLauncher.class), 0).isEnabled();
        } catch (PackageManager.NameNotFoundException off) {
            return false; // A switched-off one isn't found.
        }
    }

    /** Whether this build has "Watch and phone" (app/build.gradle.kts: not every one may). */
    private boolean watchHere() {
        try {
            getPackageManager().getActivityInfo(new android.content.ComponentName(this, "org.promptly.sync.watch.WatchActivity"), 0);
            return true;
        } catch (PackageManager.NameNotFoundException without) {
            return false;
        }
    }

    /** The path on the saved server this launch opens. */
    private String launchPath() {
        String path = "/";
        try {
            ActivityInfo info = getPackageManager().getActivityInfo(getComponentName(), PackageManager.GET_META_DATA);
            if (info.metaData != null) path = info.metaData.getString("org.promptly.app.PATH", "/");
        } catch (PackageManager.NameNotFoundException ignored) {
            // Can't happen for our own activity; "/" is a fine fallback.
        }
        Intent intent = getIntent();
        // A page a widget opens (Notes widgets: an event, a task, a note).
        String widgetPath = intent == null ? null : safePath(intent.getStringExtra(EXTRA_URL_PATH));
        // A path asked for by another app (P Maps' map links) or by the app itself
        // (the voice notification opens its channel). Paths on our own server only.
        String asked = intent == null ? null : intent.getStringExtra(EXTRA_PATH);
        if (widgetPath != null) {
            path = widgetPath;
        } else if (asked != null && asked.startsWith("/") && !asked.startsWith("//") && !asked.contains("\\")) {
            path = asked;
        }
        return path;
    }

    /** "&np=<sha-256>" while the app's own notifications are on (see NativePush), else "". */
    private String nativePush() {
        try {
            android.content.SharedPreferences p = getSharedPreferences("push", MODE_PRIVATE);
            String endpoint = p.getString("endpoint", null);
            String server = p.getString("server", null);
            if (!p.getBoolean("sent", false) || endpoint == null || server == null || !server.equals(Server.get(this))) return "";
            android.app.NotificationManager nm = getSystemService(android.app.NotificationManager.class);
            if (nm == null || !nm.areNotificationsEnabled()) return "";
            byte[] d = java.security.MessageDigest.getInstance("SHA-256").digest(endpoint.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder("&np=");
            for (byte b : d) hex.append(String.format("%02x", b));
            return hex.toString();
        } catch (Exception e) {
            return "";
        }
    }

    // ---- Share targets (Porch, WP-P1.7) ----------------------------------------
    // A launcher with METADATA_SHARE_TARGET (gen_suite.py SHARE_TARGETS) is in the
    // share sheet. The library hands Chrome the share target as written; Chrome
    // needs its action to be a full URL on the verified site, and the server is
    // only known here, at run time. So before launching, the action path gets
    // the saved server in front of it.

    @Override
    protected void launchTwa() {
        absoluteShareTarget();
        super.launchTwa();
    }

    private void absoluteShareTarget() {
        String server = Server.get(this);
        if (server == null) return;
        try {
            Field metaField = LauncherActivity.class.getDeclaredField("mMetadata");
            metaField.setAccessible(true);
            Object meta = metaField.get(this);
            if (meta == null) return;
            Field targetField = meta.getClass().getDeclaredField("shareTarget");
            targetField.setAccessible(true);
            String json = (String) targetField.get(meta);
            String fixed = withServer(json, server);
            if (fixed != null && !fixed.equals(json)) targetField.set(meta, fixed);
        } catch (ReflectiveOperationException | RuntimeException e) {
            // The page still opens; only the shared items don't come along.
            Log.w("SuiteLauncher", "Couldn't set the share target's server", e);
        }
    }

    /** The share target JSON with a relative {@code "action": "/path"} made absolute
     *  against {@code server} ("https://home.example"). Anything else is returned as is. */
    static String withServer(String json, String server) {
        if (json == null || server == null) return json;
        String base = server.endsWith("/") ? server.substring(0, server.length() - 1) : server;
        return json.replaceFirst("\"action\"\\s*:\\s*\"/(?!/)", "\"action\": \"" + java.util.regex.Matcher.quoteReplacement(base) + "/");
    }
}
