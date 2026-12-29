"""Writes the Promptly Android app's launchers: one activity + adaptive icon
per app, and the manifest. Run with /w = repo root (needs Pillow)."""

from pathlib import Path
from PIL import Image, ImageChops

W = Path("/w")
MOD = W / "android/suite/src/main"
PUB = W / "frontend/public"
TERRACOTTA = "#D97757"  # Promptly's accent: every launcher icon's background
APPS = [
    # key, label, path, icon
    ("promptly", "Promptly", "/", "pwa-maskable-512.png"),
    # Projects: what the agents on the person's own computer do (frontend/src/projects). An app of
    # its own on the phone; the Windows app has it behind its switch.
    ("projects", "P Projects", "/projects", "item-icons/projects-maskable-512.png"),
    ("photos", "P Photos", "/photos", "pwa-photos-maskable-512.png"),
    ("rooms", "P Rooms", "/rooms/", "item-icons/rooms-maskable-512.png"),
    ("calendar", "P Calendar", "/calendar", "item-icons/calendar-maskable-512.png"),
    ("mail", "P Mail", "/mail", "item-icons/mail-maskable-512.png"),
    ("maps", "P Maps", "/maps", "item-icons/maps-maskable-512.png"),
    ("contacts", "P Contacts", "/app/open/contacts", "item-icons/contacts-maskable-512.png"),
    ("budget", "P Budget", "/app/open/budget", "item-icons/budget-maskable-512.png"),
    ("habits", "P Habits", "/app/open/habits", "item-icons/habits-maskable-512.png"),
    ("journal", "P Journal", "/app/open/journal", "item-icons/journal-maskable-512.png"),
    ("workout", "P Workout", "/app/open/workout", "item-icons/workout-maskable-512.png"),
    ("flashcards", "P Cards", "/app/open/flashcards", "item-icons/flashcards-maskable-512.png"),
    ("boardgames", "P Games", "/app/open/boardgames", "item-icons/boardgames-maskable-512.png"),
    ("health", "P Health", "/app/open/health", "item-icons/health-maskable-512.png"),
    ("mealplan", "P Recipes", "/app/open/mealplan", "item-icons/mealplan-maskable-512.png"),
    ("meals", "P Macros", "/app/open/meals", "item-icons/meals-maskable-512.png"),
    ("trip", "P Trips", "/app/open/trip", "item-icons/trip-maskable-512.png"),
    ("tasks", "P Tasks", "/app/open/tasks", "item-icons/tasks-maskable-512.png"),
    # Notes (docs/notes-plan.md §9): long-press → New note · New list · Voice note (native, in :app).
    ("notes", "P Notes", "/notes", "item-icons/notes-maskable-512.png"),
    ("porch", "P Porch", "/porch/", "item-icons/porch-maskable-512.png"),
    # Study: an AI teacher. Its widget (what's due today) is in :app (widgets/GlanceWidgets.kt).
    ("study", "P Study", "/study", "item-icons/study-maskable-512.png"),
]

# maps-offline (WP-M7): launchers that open a native screen in :app when there's no
# connection (named as a string: :suite can't see :app's classes), and their long-press menus.
OFFLINE = {
    "maps": "org.promptly.sync.maps.NavigationActivity",
}
MAPS_SHORTCUTS = [
    # id (unique in the app), icon, label string, target activity in :app
    ("maps_drive", "ic_maps", "maps_drive", "org.promptly.sync.maps.NavigationActivity"),
    ("maps_offline", "ic_maps", "maps_offline_areas", "org.promptly.sync.maps.offline.OfflineAreasActivity"),
]
# Launchers with a long-press menu of their own (shortcuts_<key>.xml, written below).
# Append a key here to give another launcher one.
SHORTCUT_KEYS = ["promptly", "photos", "maps"]
SHORTCUT_KEYS += ["notes"]  # Notes
SHORTCUT_KEYS += ["porch"]  # Porch (WP-P2.2): long-press → New story · New post

# Native screens in :app, not web pages: they get an icon and a row in the picker, but no
# TWA launcher class or activity here. :app's manifest declares the activity-alias.
NATIVE = [
    # key, label, alias class, icon
    ("passwords", "P Passwords", "org.promptly.app.PasswordsLauncher", "item-icons/passwords-maskable-512.png"),
    ("browser", "P Browser", "org.promptly.app.BrowserLauncher", "item-icons/browser-maskable-512.png"),
    # Timers and alarms (:app's clock package): they ring without the server, so the screen is the phone's own.
    ("clock", "Clock", "org.promptly.app.ClockLauncher", "item-icons/clock-maskable-512.png"),
]

# Porch (WP-P1.7): launchers that are also a share target in Android's share
# sheet ("Share → P Porch"). A TWA does that with SEND / SEND_MULTIPLE intent
# filters plus METADATA_SHARE_TARGET: Chrome POSTs what was shared to the
# action, the web app's service worker takes it from there (as the PWA's
# share_target does). The action is a path; SuiteLauncher puts the saved
# server in front of it at launch. key -> (action path, MIME types, file field)
SHARE_TARGETS = {
    "porch": ("/porch/share-target", ("image/*", "video/*", "text/plain"), "media"),
    # Rooms: "Share → P Rooms" sends a photo, a file or a link into a conversation.
    "rooms": ("/rooms/share-target", ("image/*", "video/*", "audio/*", "application/pdf", "text/plain"), "media"),
}


def share_target_json(action: str, mimes: tuple[str, ...], field: str) -> str:
    files = [m for m in mimes if not m.startswith("text/")]
    return (
        '{"action": "%s", "method": "POST", "enctype": "multipart/form-data", '
        '"params": {"title": "title", "text": "text", "files": [{"name": "%s", "accept": [%s]}]}}'
        % (action, field, ", ".join(f'"{m}"' for m in files))
    )


java = MOD / "java/org/promptly/app"
for d in (java, MOD / "res/mipmap-anydpi-v26", MOD / "res/drawable-nodpi", MOD / "res/values"):
    d.mkdir(parents=True, exist_ok=True)

colors, activities, registry = [], [], []
for key, label, path, icon in APPS + NATIVE:
    native = (key, label, path, icon) in NATIVE
    cls = "".join(p.capitalize() for p in key.split("_")) + "Launcher"
    if not native and key in OFFLINE:
        (java / f"{cls}.java").write_text(
            "package org.promptly.app;\n\n"
            f"/** {label}: its icon opens the app's own map (Drive), which is what you see with no\n"
            f" *  connection too; pages of {path} on your server open from there, and for links.\n"
            " *  Generated by android/gen_suite.py. */\n"
            f"public class {cls} extends SuiteLauncher {{\n"
            "    @Override\n"
            "    protected String offlineActivity() {\n"
            f'        return "{OFFLINE[key]}";\n'
            "    }\n\n"
            "    @Override\n"
            "    protected boolean nativeFirst() {\n"
            "        return true;\n"
            "    }\n"
            "}\n"
        )
    elif not native:
        (java / f"{cls}.java").write_text(
            "package org.promptly.app;\n\n"
            f"/** {label}: opens {path} on your server. Generated by android/gen_suite.py. */\n"
            f"public class {cls} extends SuiteLauncher {{}}\n"
        )
    # Every icon terracotta: lift the web icon's white symbol off its own
    # colour (the whiter a pixel, the more of the symbol it is) and put it on
    # Promptly's terracotta background.
    with Image.open(PUB / icon) as im:
        rgb = im.convert("RGB")
        r, g, b = rgb.getpixel((4, 4))
        floor = min(r, g, b) + 30  # a little above the background's lightest channel
        lo = rgb.split()
        mins = ImageChops.darker(ImageChops.darker(lo[0], lo[1]), lo[2])
        alpha = mins.point(lambda v: 0 if v <= floor else min(255, round((v - floor) * 255 / max(1, 255 - floor))))
        glyph = Image.new("RGBA", rgb.size, (255, 255, 255, 0))
        glyph.putalpha(alpha)
        glyph.save(MOD / f"res/drawable-nodpi/fg_{key}.png", optimize=True)
    colors.append(f'    <color name="bg_{key}">{TERRACOTTA}</color>')
    (MOD / f"res/mipmap-anydpi-v26/ic_{key}.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<!-- The web app\'s maskable icon, inset so its safe zone fills the visible part. -->\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        f'    <background android:drawable="@color/bg_{key}" />\n'
        f'    <foreground><inset android:drawable="@drawable/fg_{key}" android:inset="9dp" /></foreground>\n'
        '</adaptive-icon>\n'
    )
    if native:
        registry.append(f'        {{"{key}", "{label}", "{path}"}},')
        continue
    # Long-press menus: Promptly → Choose apps / Change server; P Photos → Backup settings;
    # P Maps → Drive / Offline areas.
    shortcuts = (
        f'\n            <meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts_{key}" />'
        if key in SHORTCUT_KEYS else ""
    )
    if key != "promptly":
        registry.append(f'        {{"{key}", "{label}", "org.promptly.app.{cls}"}},')
    # On out of the box: Promptly and Projects (and Browser and Passwords, in :app). The picker
    # turns the rest on.
    enabled = "true" if key in ("promptly", "projects") else "false"
    # Porch (WP-P1.7): in the share sheet too, for what this app takes.
    share = ""
    if key in SHARE_TARGETS:
        _action, mimes, _field = SHARE_TARGETS[key]
        types = "".join(f'\n                <data android:mimeType="{m}" />' for m in mimes)
        share = f'''
            <meta-data android:name="android.support.customtabs.trusted.METADATA_SHARE_TARGET" android:resource="@string/share_target_{key}" />
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />{types}
            </intent-filter>'''
    activities.append(f'''
        <activity
            android:name=".{cls}"
            android:label="{label}"
            android:enabled="{enabled}"
            android:icon="@mipmap/ic_{key}"
            android:roundIcon="@mipmap/ic_{key}"
            android:taskAffinity="org.promptly.app.{key}"
            android:theme="@style/Launch"
            android:exported="true">
            <meta-data android:name="org.promptly.app.PATH" android:value="{path}" />{shortcuts}
            <meta-data android:name="android.support.customtabs.trusted.STATUS_BAR_COLOR" android:resource="@color/bar" />
            <meta-data android:name="android.support.customtabs.trusted.NAVIGATION_BAR_COLOR" android:resource="@color/bar" />
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>{share}
        </activity>''')

def shortcut_xml(note: str, items: list[tuple[str, str, str, str]]) -> str:
    body = "".join(
        f'    <shortcut android:shortcutId="{sid}" android:enabled="true" android:icon="@mipmap/{icon}"\n'
        f'        android:shortcutShortLabel="@string/{label}">\n'
        '        <intent android:action="android.intent.action.VIEW" android:targetPackage="org.promptly.app"\n'
        f'            android:targetClass="{target}" />\n'
        '    </shortcut>\n'
        for sid, icon, label, target in items
    )
    return (
        f'<?xml version="1.0" encoding="utf-8"?>\n<!-- {note} -->\n'
        f'<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">\n{body}</shortcuts>\n'
    )


(MOD / "res/xml").mkdir(exist_ok=True)
(MOD / "res/xml/shortcuts_promptly.xml").write_text(shortcut_xml("Long-press Promptly.", [
    ("apps", "ic_promptly", "choose_apps", "org.promptly.app.ChooseAppsActivity"),
    ("server", "ic_promptly", "change_server", "org.promptly.app.SetupActivity"),
    ("backup", "ic_photos", "photo_backup", "org.promptly.sync.MainActivity"),
    # Talking to Promptly (WP-T5): a Talk conversation, in the assistant sheet.
    ("talk", "ic_promptly", "talk", "org.promptly.sync.assistant.AssistantActivity"),
]))
(MOD / "res/xml/shortcuts_photos.xml").write_text(shortcut_xml("Long-press P Photos: photo backup (the app module's MainActivity).", [
    ("photos_backup", "ic_photos", "backup_settings", "org.promptly.sync.MainActivity"),
]))
(MOD / "res/xml/shortcuts_maps.xml").write_text(shortcut_xml(
    "Long-press P Maps: the offline map (Drive) and Offline areas, native screens in the app module.", MAPS_SHORTCUTS,
))
(MOD / "res/values/strings.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
    '    <string name="change_server">Change server</string>\n'
    '    <string name="choose_apps">Choose apps</string>\n'
    '    <string name="backup_settings">Backup settings</string>\n'
    '    <string name="photo_backup">Photo backup</string>\n'
    '    <string name="maps_drive">Drive</string>\n'
    '    <string name="maps_offline_areas">Offline areas</string>\n'
    '    <string name="talk">Talk</string>\n'
    # Notes: P Notes' long-press menu.
    '    <string name="notes_new_note">New note</string>\n'
    '    <string name="notes_new_list">New list</string>\n'
    '    <string name="notes_voice_note">Voice note</string>\n'
    # Porch: P Porch's long-press menu.
    '    <string name="porch_new_story">New story</string>\n'
    '    <string name="porch_new_post">New post</string>\n'
    '</resources>\n'
)
# Porch (WP-P2.2): long-press P Porch → New story (the phone's camera is one tap
# away there) or New post. Each opens the Porch launcher at that page
# (SuiteLauncher.EXTRA_URL_PATH, a path on the saved server).
(MOD / "res/xml/shortcuts_porch.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<!-- Long-press P Porch: New story, New post. -->\n'
    '<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">\n'
    + "".join(
        f'    <shortcut android:shortcutId="{sid}" android:enabled="true" android:icon="@mipmap/ic_porch"\n'
        f'        android:shortcutShortLabel="@string/{sid}">\n'
        '        <intent android:action="android.intent.action.VIEW" android:targetPackage="org.promptly.app"\n'
        '            android:targetClass="org.promptly.app.PorchLauncher">\n'
        f'            <extra android:name="org.promptly.app.URL_PATH" android:value="{path}" />\n'
        '        </intent>\n'
        '    </shortcut>\n'
        for sid, path in (("porch_new_story", "/porch/story/new"), ("porch_new_post", "/porch/new"))
    )
    + '</shortcuts>\n'
)
# Notes: long-press P Notes → the native quick capture screens in :app (they work with
# no signal). New list is Quick note opened as a list (its data says so).
(MOD / "res/xml/shortcuts_notes.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<!-- Long-press P Notes: quick capture (the app module\'s capture screens). -->\n'
    '<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">\n'
    + "".join(
        f'    <shortcut android:shortcutId="{sid}" android:enabled="true" android:icon="@mipmap/ic_notes"\n'
        f'        android:shortcutShortLabel="@string/{label}">\n'
        '        <intent android:action="android.intent.action.VIEW" android:targetPackage="org.promptly.app"\n'
        f'            android:targetClass="{target}" android:data="{data}" />\n'
        '    </shortcut>\n'
        for sid, label, target, data in (
            ("notes_new_note", "notes_new_note", "org.promptly.sync.capture.QuickNoteActivity", "promptly-widget://new-note"),
            ("notes_new_list", "notes_new_list", "org.promptly.sync.capture.QuickNoteActivity", "promptly-widget://new-list"),
            ("notes_voice_note", "notes_voice_note", "org.promptly.sync.capture.VoiceNoteActivity", "promptly-widget://voice-note"),
        )
    )
    + '</shortcuts>\n'
)
# Porch (WP-P1.7): each share target's JSON, in its own resource file.
(MOD / "res/values/share_targets.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    '<!-- Generated by android/gen_suite.py: METADATA_SHARE_TARGET for each launcher that takes shares. -->\n'
    '<resources>\n'
    + "".join(
        # Quotes escaped, or Android's resource compiler drops them.
        f'    <string name="share_target_{k}" translatable="false">{share_target_json(*v).replace(chr(34), chr(92) + chr(34))}</string>\n'
        for k, v in SHARE_TARGETS.items()
    )
    + '</resources>\n'
)
(java / "Apps.java").write_text(
    "package org.promptly.app;\n\n"
    "/** The apps the picker can put on the home screen: key, label, launcher class.\n"
    " *  Promptly itself is always on. Public for the app panel widget (org.promptly.sync.widgets).\n"
    " *  Generated by android/gen_suite.py. */\n"
    "public final class Apps {\n"
    "    private Apps() {}\n\n"
    "    public static final String[][] ALL = {\n" + "\n".join(registry) + "\n    };\n}\n"
)
(MOD / "res/values/colors.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="bar">#1C1917</color>\n'
    + "\n".join(colors) + "\n</resources>\n"
)
(MOD / "res/values/styles.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
    '    <!-- Nothing to draw: the launcher hands straight over to Chrome. -->\n'
    '    <style name="Launch" parent="android:Theme.Translucent.NoTitleBar" />\n</resources>\n'
)
(MOD / "AndroidManifest.xml").write_text(f'''<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by android/gen_suite.py from its APPS list — edit that, not this. -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <queries>
        <intent>
            <action android:name="android.support.customtabs.action.CustomTabsService" />
        </intent>
    </queries>

    <!-- Merged into the app (:app sets its label, icon and manage-space screen). -->
    <application>

        <!-- Chrome shows a server full screen (no URL bar) when its
             /.well-known/assetlinks.json names this app and its signing key. -->

        <!-- Which icons are on the home screen. -->
        <activity
            android:name=".ChooseAppsActivity"
            android:label="Choose apps"
            android:exported="true"
            android:theme="@android:style/Theme.Material.NoActionBar" />

        <!-- Which server: filled in by the Install apps page's link, or typed once. -->
        <activity
            android:name=".SetupActivity"
            android:label="Promptly"
            android:exported="true"
            android:theme="@android:style/Theme.Material.NoActionBar"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="promptlyapp" android:host="setup" />
            </intent-filter>
        </activity>

        <!-- Settings → Storage → "Manage space": the saved server's site data.
             The library's own activity must exist too (the TWA launcher's site
             settings shortcut points at it). -->
        <activity android:name=".ManageData" android:exported="false" />
        <activity android:name="com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity" android:exported="false" />

        <!-- Android 13+: when a page asks to send notifications, Chrome has this app
             ask for Android's notification permission, through this screen. Without
             it the hand-off fails and notifications come from Chrome instead. -->
        <activity
            android:name="com.google.androidbrowserhelper.trusted.NotificationPermissionRequestActivity"
            android:exported="false"
            android:theme="@android:style/Theme.Translucent.NoTitleBar" />

        <!-- Web push from the site shows as this app's notifications, and pages get
             their location through this app. -->
        <service
            android:name=".Delegation"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.support.customtabs.trusted.TRUSTED_WEB_ACTIVITY_SERVICE" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
        </service>
{"".join(activities)}
    </application>
</manifest>
''')
print(len(APPS), "launchers")
