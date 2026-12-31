import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing: a keystore kept OUTSIDE the repo. build-release.ps1 points
// here with -Psigning=<path to keystore.properties>; debug builds don't need it.
val signingProps: Properties? = (findProperty("signing") as String?)?.let { path ->
    Properties().apply { file(path).inputStream().use { load(it) } }
}

// Watch and phone reads Health Connect (the watch package). Google asks for its Health apps form
// from apps on the closed, open and production tracks; ours is only on internal testing. If Play
// ever refuses a build for it, this one line takes the permissions and the screen out again.
val healthOnPlay = true

android {
    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            it.systemProperty("pw.stack", System.getProperty("pw.stack") ?: "")
            it.systemProperty("pw.frontend", rootDir.resolve("../frontend").absolutePath)
            it.maxHeapSize = "1g"
        }
    }
    namespace = "org.promptly.sync"
    // GeckoView asks for 37.2 (sdkmanager "platforms;android-37.2").
    compileSdk { version = release(37) { minorApiLevel = 2 } }

    defaultConfig {
        // The one Promptly Android app: the home-screen launchers (:suite) plus
        // photo backup (this module, which grew out of PromptlySync — hence
        // the org.promptly.sync code namespace).
        applicationId = "org.promptly.app"
        // 29: the car screen's navigation library needs it.
        minSdk = 29
        targetSdk = 37
        versionCode = 45
        versionName = "1.25.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (signingProps != null) {
            create("release") {
                storeFile = file(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        // The navigation engine is native code. Phones are arm64; x86_64 is only
        // for the emulator, and would add a lot to the download.
        debug {
            ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        }
        release {
            // -PemulatorAbi: to try a release build on the emulator.
            ndk { abiFilters += if (hasProperty("emulatorAbi")) listOf("arm64-v8a", "x86_64") else listOf("arm64-v8a") }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (signingProps != null) signingConfig = signingConfigs.getByName("release")
        }
        // -Pminified: what ships, R8 and all, but signed with the debug key. To measure and try,
        // with no release key near it: gradlew :app:assembleServerMinified -Pminified [-PemulatorAbi]
        if (hasProperty("minified")) create("minified") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
        }
    }

    // Two ways the same app (same package, same versionCode) reaches a phone:
    //  - server: the APK your Promptly server hands out, which updates itself
    //    (Updater, REQUEST_INSTALL_PACKAGES; src/server).
    //  - play: the Google Play build (internal test track), which Play updates. No
    //    self-updater and no install-packages permission (src/play). Real cars only
    //    run Android Auto apps installed from Play. build-release.ps1 -Play builds it.
    flavorDimensions += "store"
    productFlavors {
        create("server") {
            dimension = "store"
            isDefault = true
            buildConfigField("boolean", "SELF_UPDATE", "true")
            buildConfigField("boolean", "HEALTH", "true")
        }
        create("play") {
            dimension = "store"
            buildConfigField("boolean", "SELF_UPDATE", "false")
            buildConfigField("boolean", "HEALTH", healthOnPlay.toString())
        }
    }

    // A release build tried on the emulator talks to the test stack on the host. Nothing that ships.
    if (hasProperty("emulatorAbi")) sourceSets.getByName("release").res.srcDir("src/emulatorRelease/res")
    if (hasProperty("minified")) sourceSets.getByName("minified").apply {
        kotlin.srcDir("src/release/java")
        if (hasProperty("emulatorAbi")) res.srcDir("src/emulatorRelease/res")
    }

    androidResources {
        // The Browser's engine reads its own archive in place; packed twice it is only slower.
        noCompress += "ja"
    }

    packaging {
        jniLibs {
            // Compressed, for a smaller download from your server.
            useLegacyPackaging = !hasProperty("libsStored")
            // "Hey Promptly" only uses the library's JNI half and ONNX Runtime.
            excludes += listOf("**/libsherpa-onnx-c-api.so", "**/libsherpa-onnx-cxx-api.so")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // The navigation libraries use newer java.time on older phones.
        isCoreLibraryDesugaringEnabled = true
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

// The vault's data files are shared with the web client, not forked: copied from
// frontend/src/passwords/core into the APK's assets at build time.
abstract class CopyPasswordAssets : DefaultTask() {
    @get:InputFiles abstract val sources: ConfigurableFileCollection
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction
    fun copy() {
        val dir = output.get().asFile.resolve("passwords")
        dir.mkdirs()
        sources.files.forEach { it.copyTo(dir.resolve(it.name), overwrite = true) }
    }
}

val passwordCore = rootDir.resolve("../frontend/src/passwords/core")
val copyPasswordAssets = tasks.register<CopyPasswordAssets>("copyPasswordAssets") {
    sources.from(
        passwordCore.resolve("eff_large_wordlist.json"),
        passwordCore.resolve("data/password-rules.json"),
        passwordCore.resolve("data/shared-credentials.json"),
        passwordCore.resolve("data/change-password-URLs.json"),
    )
    output.set(layout.buildDirectory.dir("generated/passwordAssets"))
}
val copyPasswordVectors = tasks.register<CopyPasswordAssets>("copyPasswordVectors") {
    sources.from(passwordCore.resolve("vectors.json"), passwordCore.resolve("testing/fixture.kdbx"), fileTree(projectDir.resolve("src/test/cross/import-fixtures")))
    output.set(layout.buildDirectory.dir("generated/passwordVectors"))
}
androidComponents {
    onVariants { variant ->
        if (variant.flavorName == "server" || healthOnPlay) variant.sources.manifests.addStaticManifestFile("src/health/AndroidManifest.xml")
        variant.sources.assets?.addGeneratedSourceDirectory(copyPasswordAssets, CopyPasswordAssets::output)
        // The same shared vectors, read on the device itself by the instrumented tests.
        variant.androidTest?.sources?.assets?.addGeneratedSourceDirectory(copyPasswordVectors, CopyPasswordAssets::output)
    }
}

// The instrumented tests drive this app too: `gradlew :app:connectedServerDebugAndroidTest`.
tasks.matching { it.name == "connectedServerDebugAndroidTest" || it.name == "connectedPlayDebugAndroidTest" }.configureEach {
    dependsOn(":pwtestapp:installPlainDebug", ":pwtestapp:installBrowserDebug")
}

// The push library's encryption (Tink) comes as the desktop build, which brings the
// full protobuf and clashes with the lite one already here (LiveKit). Tink's Android
// build is the same code on protobuf-lite; the library's own docs say to swap it.
configurations.configureEach {
    resolutionStrategy.dependencySubstitution {
        substitute(module("com.google.crypto.tink:tink")).using(module("com.google.crypto.tink:tink-android:1.23.0"))
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.09.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.0")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.0")
    implementation(project(":suite"))

    // The app's own notifications (push package): the server's Web Push, received
    // through Google's push service without a Firebase project. UnifiedPush's
    // connector (decrypts) and its embedded FCM distributor; both Apache-2.0.
    implementation("org.unifiedpush.android:connector:3.3.5")
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")

    // Passwords: see passwords/ANDROID_NOTES.md. BouncyCastle for X25519, Ed25519,
    // HKDF and the Argon2 fallback; argon2kt (JNI) for the unlock's Argon2id.
    implementation("org.bouncycastle:bcprov-jdk18on:1.86")
    implementation("com.lambdapioneer.argon2kt:argon2kt:1.6.0")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.fragment:fragment-ktx:1.8.9")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.autofill:autofill:1.3.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0")
    implementation("com.google.android.gms:play-services-auth-api-phone:18.3.1")
    // Drawing QR codes on screen (a joining device, Wi-Fi). Scanning stays with ML Kit.
    implementation("com.google.zxing:core:3.5.3")

    // P Maps' driving screen and Android Auto (see the maps package). Android's
    // own GPS: Ferrostar's google-play-services module is deliberately left out.
    val ferrostar = "0.59.0"
    implementation("com.stadiamaps.ferrostar:core:$ferrostar")
    implementation("com.stadiamaps.ferrostar:ui-compose:$ferrostar")
    implementation("com.stadiamaps.ferrostar:ui-formatters:$ferrostar")
    implementation("com.stadiamaps.ferrostar:ui-maplibre:$ferrostar")
    implementation("com.stadiamaps.ferrostar:car-app:$ferrostar")
    implementation("com.stadiamaps.ferrostar:ui-maplibre-car-app:$ferrostar")
    implementation("org.maplibre.compose:maplibre-compose-android:0.13.0")
    implementation("androidx.car.app:app:1.7.0")
    // sherpa-onnx (Apache-2.0): matching "Hey Promptly" on the phone itself (WakeService).
    implementation("com.github.k2-fsa.sherpa-onnx:sherpa-onnx:v2.0.1")
    implementation("io.github.rallista:car-app-compose:0.0.2")
    // P Maps offline routing: Valhalla 3.9.0 on the phone (MIT), reading the server's
    // 3.9.1 tiles (checked in WP-M0). Bump it together with maps/Dockerfile's Valhalla.
    // Its native library follows the ABI filters above: arm64 only in release.
    implementation("io.github.rallista:valhalla-mobile:0.6.4")

    // Rooms voice channels: the background voice service (voice package).
    // LiveKit Android, Apache-2.0; brings WebRTC (BSD-3) and AudioSwitch (Apache-2.0).
    // Pinned: bump on purpose, together with the server and the web client.
    implementation("io.livekit:livekit-android:2.30.0")

    // DM calls: Android treats them as phone calls (lock screen, headsets, the car).
    // Core-Telecom, Apache-2.0. Pinned to the settled 1.0.x line; bump on purpose.
    implementation("androidx.core:core-telecom:1.0.1")

    // The Rooms camera (roomscam package): the phone's real camera, not a web page's.
    // CameraX, Apache-2.0. One version for all of its parts; bump them together.
    val camerax = "1.7.0"
    implementation("androidx.camera:camera-core:$camerax")
    implementation("androidx.camera:camera-camera2:$camerax")
    implementation("androidx.camera:camera-lifecycle:$camerax")
    implementation("androidx.camera:camera-video:$camerax")
    implementation("androidx.camera:camera-view:$camerax")
    implementation("androidx.camera:camera-extensions:$camerax")

    // Notes widgets: the home-screen widgets (Agenda, Tasks, Notes) — Jetpack Glance,
    // Apache-2.0, stable 1.2.0 (see the widgets package).
    implementation("androidx.glance:glance-appwidget:1.2.0")
    implementation("androidx.glance:glance-material3:1.2.0")
    testImplementation("androidx.glance:glance-appwidget-testing:1.2.0")

    // Watch and phone (see the watch package): reading Health Connect. Apache-2.0, stable.
    implementation("androidx.health.connect:connect-client:1.1.0")

    // The Browser (see the browser package): the engine inside Firefox, MPL-2.0. Mozilla
    // publishes it once per processor, with the same classes in each, so a build carries
    // one: arm64 for phones, x86_64 for the emulator. A debug build is for the emulator
    // unless it's asked for a phone (-PgeckoAbi=arm64-v8a).
    val gecko = "162.0.20261218144139"
    val emulatorGecko = "org.mozilla.geckoview:geckoview-x86_64:$gecko"
    val phoneGecko = "org.mozilla.geckoview:geckoview-arm64-v8a:$gecko"
    debugImplementation(if (findProperty("geckoAbi") == "arm64-v8a") phoneGecko else emulatorGecko)
    releaseImplementation(if (hasProperty("emulatorAbi")) emulatorGecko else phoneGecko)
    if (hasProperty("minified")) "minifiedImplementation"(if (hasProperty("emulatorAbi")) emulatorGecko else phoneGecko)

    // The car's rules are checked when a template is built, so build them in a test.
    testImplementation("junit:junit:4.13.2")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation("androidx.car.app:app-testing:1.7.0")
    // Notes phase 2 (N2.7): the widgets' WorkManager schedules, in Robolectric. Apache-2.0,
    // the same release as work-runtime.
    testImplementation("androidx.work:work-testing:2.12.0")

    // Instrumented tests on the emulator, driving the real system services.
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:rules:1.7.0")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}
