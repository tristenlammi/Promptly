package org.promptly.sync.maps

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.util.Log
import androidx.lifecycle.viewModelScope
import com.stadiamaps.ferrostar.composeui.notification.DefaultForegroundNotificationBuilder
import com.stadiamaps.ferrostar.core.AlternativeRouteProcessor
import com.stadiamaps.ferrostar.core.DefaultNavigationViewModel
import com.stadiamaps.ferrostar.core.CorrectiveAction
import com.stadiamaps.ferrostar.core.FerrostarCore
import com.stadiamaps.ferrostar.core.RouteDeviationHandler
import com.stadiamaps.ferrostar.core.annotation.valhalla.valhallaExtendedOSRMAnnotationPublisher
import com.stadiamaps.ferrostar.core.http.OkHttpClientProvider.Companion.toOkHttpClientProvider
import com.stadiamaps.ferrostar.core.location.NavigationLocationProvider
import com.stadiamaps.ferrostar.core.location.NavigationLocationProviding
import com.stadiamaps.ferrostar.core.location.SimulatedLocationProvider
import com.stadiamaps.ferrostar.core.location.toUserLocation
import com.stadiamaps.ferrostar.core.measurement.MeasurementSpeedUnit
import com.stadiamaps.ferrostar.core.service.FerrostarForegroundServiceManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.delay
import org.json.JSONObject
import org.promptly.sync.maps.offline.Offline
import org.promptly.sync.maps.offline.OfflineCameras
import uniffi.ferrostar.CourseFiltering
import uniffi.ferrostar.RouteDeviation
import uniffi.ferrostar.GeographicCoordinate
import uniffi.ferrostar.NavigationControllerConfig
import uniffi.ferrostar.RouteDeviationTracking
import uniffi.ferrostar.TripState
import uniffi.ferrostar.UserLocation
import uniffi.ferrostar.Waypoint
import uniffi.ferrostar.WaypointAdvanceMode
import uniffi.ferrostar.WaypointKind
import uniffi.ferrostar.stepAdvanceDistanceEntryAndExit
import uniffi.ferrostar.stepAdvanceDistanceToEndOfStep
import java.time.Instant
import java.util.Locale
import kotlin.time.Duration.Companion.seconds

/** How you asked to travel. */
data class ThroughPoint(val lat: Double, val lon: Double, val heading: Int?)

data class TripOptions(val mode: String = "drive", val tolls: Boolean = false, val highways: Boolean = false, val ferries: Boolean = false)

sealed interface CameraAlert {
    data object None : CameraAlert
    data class Ahead(val metres: Int, val limit: Int?) : CameraAlert
}

/** The trip in progress, shared by the phone's driving screen and the car's.
 *  Uses Android's own GPS, never Google Play's location service, and asks only
 *  this server for routes. */
object Nav {
    private const val TAG = "PromptlyNav"
    private const val SAME_PLACE_METRES = 500f

    /** How long "You've arrived" waits for Done before the trip ends by itself, so a
     *  phone left in a pocket doesn't keep the GPS on all afternoon. */
    private const val ARRIVAL_ENDS_AFTER_MS = 180_000L
    private const val REACHED_METRES = 100f
    private const val CARRY_ON_AFTER_MS = 3_000L

    @SuppressLint("StaticFieldLeak") // the application context
    private lateinit var app: Context
    private var core: FerrostarCore? = null
    private var model: TripModel? = null
    private var routes: HybridRouteProvider? = null
    // Lives as long as the app: watches the one trip for both screens.
    private val watching = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var voice: NavVoice? = null
    private var liveJob: Job? = null
    private var lastOptions: TripOptions? = null
    private val _style = MutableStateFlow<String?>(null)
    val style = _style.asStateFlow()
    private val _error = MutableStateFlow<String?>(null)
    val error = _error.asStateFlow()
    private val _camera = MutableStateFlow<CameraAlert>(CameraAlert.None)
    val camera = _camera.asStateFlow()
    /** What traffic adds to the rest of the trip, and the arrival time with it. */
    data class TrafficNow(val addsMinutes: Int, val arriveAt: Instant, val jams: List<Jam> = emptyList(), val at: Instant = Instant.now())

    /** When you'll arrive: traffic's answer while it's fresh, else the trip's own count. */
    fun arriveAt(secondsLeft: Double, now: Instant = Instant.now()): Instant {
        val t = _traffic.value
        return TripClock.arrive(now, t?.arriveAt, t?.at, secondsLeft)
    }

    /** The road still to drive, from where you are (not from the start of the step you're on). */
    private fun roadAhead(state: com.stadiamaps.ferrostar.core.NavigationUiState): List<Pair<Double, Double>> =
        TripClock.roadAhead(state.remainingSteps.orEmpty().map { s -> s.geometry.map { it.lat to it.lng } }, state.location?.coordinates?.let { it.lat to it.lng })

    /** A stretch of the road ahead that's slow ("slow") or nearly stopped ("jam"). */
    data class Jam(val kind: String, val line: List<Pair<Double, Double>>)

    /** Another way that's enough quicker to mention. */
    data class FasterRoute(val savesMinutes: Int, val viaName: String?, val through: List<ThroughPoint>, val reason: String? = null)

    /** Something reported on the road ahead. */
    data class Hazard(val id: String, val label: String, val text: String, val road: String?, val lat: Double, val lon: Double, val delayMinutes: Int, val closed: Boolean, val remainingThere: Double)
    data class HazardAlert(val hazard: Hazard, val metres: Int)
    private val _hazard = MutableStateFlow<HazardAlert?>(null)
    val hazard = _hazard.asStateFlow()
    private var hazards: List<Hazard> = emptyList()
    private val spokenHazards = mutableSetOf<String>()
    private var lastRemaining = 0.0

    /** A stop added during the drive, which can be taken off again. */
    private val _addedStop = MutableStateFlow<Stop?>(null)
    val addedStop = _addedStop.asStateFlow()
    private var lastWarningCheck = 0L
    private val _faster = MutableStateFlow<FasterRoute?>(null)
    val faster = _faster.asStateFlow()
    private var declinedAt = 0L
    private var declinedSaves = 0
    private var destination: Stop? = null
    private var multiStop = false

    /** A trip that stopped without you ending it or getting there: the car asked P Maps to
     *  stop (another app started directions), or the trip stopped by itself. The car and the
     *  phone offer to carry on with it. */
    data class Unfinished(val stops: List<Stop>, val options: TripOptions)
    private val _unfinished = MutableStateFlow<Unfinished?>(null)
    val unfinished = _unfinished.asStateFlow()
    // This trip's stops, and the ones you've been to.
    private var tripStops: List<Stop> = emptyList()
    private var tripOptions: TripOptions? = null
    private val reached = HashSet<Int>()
    // Set by stop() just before the trip is ended: who ended it.
    private var endingByYou = false
    private var endingByCar = false
    // A trip that stopped by itself is picked up again once, not over and over.
    private var carriedOn = false

    private val _traffic = MutableStateFlow<TrafficNow?>(null)
    val traffic = _traffic.asStateFlow()
    private var trafficJob: Job? = null
    // Counts new routes after wrong turns: the traffic check looks again when it moves.
    private val rerouted = MutableStateFlow(0L)
    private val _arrived = MutableStateFlow(false)
    val arrived = _arrived.asStateFlow()
    /** Where you arrived, for "You've arrived at Home". */
    var arrivedAt: String? = null
        private set
    private var arrivalJob: Job? = null

    /** The trip ended (from the car, the phone, the assistant or by itself), so a
     *  screen still showing it can close. */
    private val _ended = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val ended = _ended.asSharedFlow()

    /** A speed camera coming up, once for each, for the car's screen. */
    private val _cameraWarning = MutableSharedFlow<CameraAlert.Ahead>(extraBufferCapacity = 2)
    val cameraWarning = _cameraWarning.asSharedFlow()

    /** Where the last route came from: the screens say "Offline route" when it was the phone. */
    private val _routeSource = MutableStateFlow<RouteSource?>(null)
    val routeSource = _routeSource.asStateFlow()

    /** Your server can't be reached (no signal, mostly): traffic, warnings and the assistant
     *  are paused, and directions carry on from the phone. */
    private val _noSignal = MutableStateFlow(false)
    val noSignal = _noSignal.asStateFlow()

    /** Off the route, with no new one to be had offline: what to do, in words. */
    private val _offRoute = MutableStateFlow<String?>(null)
    val offRoute = _offRoute.asStateFlow()
    private var offRouteSaid = false

    /** The points holding the trip to the way you picked, until you leave it. */
    @Volatile
    private var pinned: List<ThroughPoint> = emptyList()

    @Volatile private var cameras: List<Camera> = emptyList()
    private val warned = mutableSetOf<Camera>()
    private val closestSoFar = mutableMapOf<Camera, Float>()
    // Which route the cameras are for: every new route gets its own, wrong turns too.
    private var camerasFor: Triple<Int, GeographicCoordinate, GeographicCoordinate>? = null
    private var cameraJob: Job? = null
    private var lastFix: UserLocation? = null
    // Was this trip planned from somewhere you aren't (an old or rough position)?
    private val startWatch = StartWatch()
    private var startLine: Pair<List<GeographicCoordinate>, List<Pair<Double, Double>>>? = null

    val locationProvider: NavigationLocationProvider by lazy {
        NavigationLocationProvider(
            liveProviding = LiveLocation(app),
            simulatedProvider = SimulatedLocationProvider(warpFactor = 2u, initialLocation = Location("sim")),
        )
    }

    // The navigation library works through each fix on one thread and swaps a new route
    // in on another, with nothing between them: a fix caught mid-swap could put the old
    // route's steps back under the new route's line. So both take turns here.
    private val oneAtATime = Mutex()
    private val takingTurns = object : NavigationLocationProviding {
        override suspend fun lastLocation(): Location? = locationProvider.lastLocation()

        override fun locationUpdates(intervalMillis: Long) = flow {
            locationProvider.locationUpdates(intervalMillis).collect { fix -> oneAtATime.withLock { emit(fix) } }
        }
    }

    fun init(context: Context) {
        if (!::app.isInitialized) {
            app = context.applicationContext
            // A trip's notification silent and out of the way (before the trip makes it).
            QuietNotes.set(app)
        }
    }

    private val _theme by lazy {
        val saved = app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).getString("theme", null)
        MutableStateFlow(MapTheme.entries.firstOrNull { it.name == saved } ?: MapTheme.AUTO)
    }

    /** Map colours: by the sun, or always light, or always dark. */
    val themeNow: kotlinx.coroutines.flow.StateFlow<MapTheme> get() = _theme

    /** Whether the phone's map is dark right now. Null until it has been worked out. */
    private val _dark = MutableStateFlow<Boolean?>(null)
    val dark = _dark.asStateFlow()

    fun setTheme(theme: MapTheme) {
        app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).edit().putString("theme", theme.name).apply()
        _theme.value = theme
        watching.launch { applyTheme() }
    }

    /** The phone's map, kept in step with the sun for as long as [scope] lives: it
     *  turns dark at sunset and light at sunrise in the middle of a drive. Only the
     *  colours change; the trip, the route and the camera stay as they are. */
    fun loadStyle(scope: kotlinx.coroutines.CoroutineScope) {
        scope.launch {
            while (isActive) {
                applyTheme()
                delay(if (_style.value == null) 5_000 else 60_000)
            }
        }
        // "3D buildings" turned on or off (here, or on the web): the map is redrawn.
        scope.launch { Buildings3d.now(app).collect { applyTheme() } }
        scope.launch { Buildings3d.refresh(app) }
    }

    private val theming = Mutex()

    /** Whether the style now showing has "3D buildings" in it (phone, car). */
    @Volatile private var styleBlocks: Boolean? = null
    @Volatile private var carStyleBlocks: Boolean? = null

    private suspend fun applyTheme() = theming.withLock {
        val fix = lastFix?.let { it.coordinates.lat to it.coordinates.lng }
            ?: runCatching { locationProvider.lastLocation() }.getOrNull()?.let { it.latitude to it.longitude }
        val dark = Daylight.mapDark(_theme.value, fix)
        val blocks = Buildings3d.on(app)
        if (dark == _dark.value && blocks == styleBlocks && _style.value != null) return@withLock
        runCatching { Maps.styleFile(app, dark) }
            .onSuccess {
                _style.value = it
                _dark.value = dark
                styleBlocks = blocks
            }
            .onFailure {
                // Still showing the other colours: better than no map.
                if (_style.value == null) _error.value = it.message ?: "Couldn't load the map."
            }
    }

    /** The car's map: light or dark by the same rule as the phone's (the sun where you
     *  are, or your Always light / Always dark choice). It used to follow the car's own
     *  day/night signal alone, and some cars say "night" all day, so the map never went
     *  light. The car's signal still counts when the choice is Automatic and the sun
     *  can't be worked out. */
    private val _carStyle = MutableStateFlow<String?>(null)
    val carStyle = _carStyle.asStateFlow()
    private val _carDark = MutableStateFlow<Boolean?>(null)
    val carDark = _carDark.asStateFlow()
    @Volatile private var carSaysDark = true
    private val carTheming = Mutex()

    /** Kept in step for as long as [scope] lives: sunset and sunrise mid-drive, and a
     *  changed choice, change the colours. [carSays] is the car's own signal. */
    fun loadCarStyle(scope: kotlinx.coroutines.CoroutineScope, carSays: Boolean) {
        carSaysDark = carSays
        scope.launch {
            while (isActive) {
                applyCarTheme()
                delay(if (_carStyle.value == null) 5_000 else 60_000)
            }
        }
        scope.launch { _theme.collect { applyCarTheme() } }
        // "3D buildings" turned on or off (here, or on the web): the map is redrawn.
        scope.launch { Buildings3d.now(app).collect { applyCarTheme() } }
        scope.launch { Buildings3d.refresh(app) }
    }

    /** The car's headlights came on or went off. */
    fun carSaid(scope: kotlinx.coroutines.CoroutineScope, dark: Boolean) {
        carSaysDark = dark
        scope.launch { applyCarTheme() }
    }

    private suspend fun applyCarTheme() = carTheming.withLock {
        val fix = lastFix?.let { it.coordinates.lat to it.coordinates.lng }
            ?: runCatching { locationProvider.lastLocation() }.getOrNull()?.let { it.latitude to it.longitude }
        val dark = Daylight.carDark(_theme.value, fix, carSaysDark)
        val blocks = Buildings3d.on(app)
        if (dark == _carDark.value && blocks == carStyleBlocks && _carStyle.value != null) return@withLock
        runCatching { Maps.styleFile(app, dark) }
            .onSuccess {
                _carStyle.value = it
                _carDark.value = dark
                carStyleBlocks = blocks
            }
            .onFailure { if (_carStyle.value == null) _error.value = it.message ?: "Couldn't load the map." }
    }

    /** The view model the screens draw from. There's only ever one, so the phone's
     *  driving screen and the car's always show the same trip; [options] are the ones
     *  the next route is asked for with. */
    fun viewModel(options: TripOptions = lastOptions ?: TripOptions()): TripModel {
        val provider = provider()
        provider.options = options
        lastOptions = options
        model?.let { return it }
        Maps.server(app) ?: throw IllegalStateException("Not signed in")
        val config = NavigationControllerConfig(
            WaypointAdvanceMode.WaypointWithinRange(60.0),
            stepAdvanceDistanceEntryAndExit(30u, 5u, 50u),
            stepAdvanceDistanceToEndOfStep(10u, 50u),
            // Our own check: the library's ignored any fix vaguer than its limit, so a
            // phone in a cupholder never got a new route after a wrong turn.
            RouteDeviationTracking.Custom(OffRouteDetector()),
            CourseFiltering.SNAP_TO_ROUTE,
        )
        val built = FerrostarCore(
            provider,
            Maps.client(app, Maps.DRIVING_TIMEOUT_SECONDS).toOkHttpClientProvider(),
            takingTurns,
            config,
            FerrostarForegroundServiceManager(app, DefaultForegroundNotificationBuilder(app)),
        )
        val observer = voice()
        observer.setMuted(sound() != Sound.ALL)
        // The car's Talk answer waits until a direction has been said: [promptPlaying]
        // asks this voice, which knows exactly when it is speaking.
        built.spokenInstructionObserver = observer
        // A new route within a few seconds of leaving the old one, and again soon
        // after if you keep going your own way (the library waits 5 s and 50 m).
        built.minimumTimeBeforeRecalculation = 3.seconds
        built.minimumMovementBeforeRecalculation = 20.0
        // From where you are to your stops, not back through the points that pinned
        // the way you'd picked: that sent you round to rejoin the old route.
        built.deviationHandler = RouteDeviationHandler { _, _, remaining ->
            val stops = OffRouteWatch.stopsOnly(remaining, pinned, { it.kind == WaypointKind.VIA }) { it.coordinate.lat to it.coordinate.lng }
            Log.i(TAG, "Off the route: asking for a new one to ${stops.size} stop(s), ${remaining.size - stops.size} pinned point(s) let go")
            CorrectiveAction.GetNewRoutes(stops)
        }
        built.alternativeRouteProcessor = AlternativeRouteProcessor { c, found ->
            found.firstOrNull()?.let { route -> runBlocking { oneAtATime.withLock { c.replaceRoute(route) } } }
        }
        core = built
        return TripModel(built).also {
            model = it
            watch(it)
        }
    }

    /** What every trip needs, whichever screen (if any) is showing it: arriving,
     *  the cameras on each new route (wrong turns included), and the warnings. */
    private fun watch(vm: TripModel) {
        var wasNavigating = false
        vm.navigationUiState.onEach { state ->
            val navigating = state.isNavigating()
            if (wasNavigating && !navigating) {
                if (state.tripState is TripState.Complete) arrivedNow() else stoppedEarly()
            }
            wasNavigating = navigating
            state.location?.let { lastFix = it }
            // Back on the route (or the trip's over): the "head back" note has done its job.
            if (state.routeDeviation !is RouteDeviation.Deviation && _offRoute.value != null) {
                _offRoute.value = null
                offRouteSaid = false
            }
            if (navigating) {
                checkStart(state.location, state.routeGeometry)
                state.location?.let { at -> noteReached(at.coordinates.lat, at.coordinates.lng) }
                state.routeGeometry?.let(::routeIs)
                state.location?.let { onLocation(it.coordinates.lat, it.coordinates.lng) }
                speedNow(
                    state.location?.speed?.value?.times(3.6),
                    state.currentAnnotation?.speedLimit?.value(MeasurementSpeedUnit.KilometersPerHour)?.let { Math.round(it).toInt() },
                )
            }
        }.launchIn(watching)
    }

    /** The first good fixes of a trip: if they say the route was planned from
     *  somewhere you aren't, it's asked for again from where you are. */
    private fun checkStart(at: UserLocation?, line: List<GeographicCoordinate>?) {
        if (at == null || line == null || line.size < 2) return
        val points = startLine?.takeIf { it.first === line }?.second
            ?: line.map { it.lat to it.lng }.also { startLine = line to it }
        val now = System.currentTimeMillis()
        val fix = OffRouteWatch.Fix(at.coordinates.lat, at.coordinates.lng, at.horizontalAccuracy)
        if (startWatch.check(fix, now - at.timestamp.toEpochMilli(), now, points) != StartWatch.Verdict.REPLAN) return
        val c = core ?: return
        val vm = model ?: return
        val rest = tripStops.filterIndexed { i, _ -> i !in reached }.ifEmpty { tripStops.takeLast(1) }
        if (rest.isEmpty()) return
        // Never where: just that it happened, for "Recent problems" after a drive.
        Log.i(TAG, "The route was planned from somewhere else (fix good to ${at.horizontalAccuracy.toInt()} m): asking again from here")
        vm.viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                fun stopAt(s: Stop) = Waypoint(coordinate = GeographicCoordinate(s.lat, s.lon), kind = WaypointKind.BREAK)
                val waypoints = rest.dropLast(1).map(::stopAt) + pinned.map(::viaPoint) + rest.takeLast(1).map(::stopAt)
                val route = provider().fetch(at, waypoints).first()
                withContext(Dispatchers.Main) {
                    oneAtATime.withLock { if (vm.navigationUiState.value.isNavigating()) c.replaceRoute(route) }
                }
                startWatch.replanned(at.coordinates.lat, at.coordinates.lng)
            }.onFailure {
                // The route you have still stands, and leaving it is still noticed.
                Log.w(TAG, "Couldn't ask for the route again from here", it)
            }
        }
    }

    /** A new route, from you or from Ferrostar after a wrong turn: its own cameras. */
    private fun routeIs(line: List<GeographicCoordinate>) {
        if (line.size < 2) return
        val key = Triple(line.size, line.first(), line.last())
        if (key == camerasFor) return
        camerasFor = key
        // This route's map, kept for a week, so a dead spot on the way doesn't blank it.
        org.promptly.sync.maps.offline.MapTiles.saveTrip(app, line.map { it.lat to it.lng })
        cameraJob?.cancel()
        cameraJob = watching.launch(Dispatchers.IO + keepDriving) {
            val points = line.map { it.lat to it.lng }
            val downloaded = java.io.File(Offline.store(app).baseDir, "cameras.json")
            // No signal: the cameras downloaded with your offline areas, matched on the phone.
            fun onPhone(): Boolean {
                if (!downloaded.isFile) return false
                cameras = OfflineCameras.along(OfflineCameras.all(downloaded), points)
                _routeCameras.value = cameras
                Log.i(TAG, "Cameras from the phone: ${cameras.size} on this route")
                return true
            }
            if (!Offline.online(app) && onPhone()) return@launch
            try {
                cameras = Maps.cameras(app, Maps.encodeShape(points))
                _routeCameras.value = cameras
            } catch (e: java.io.IOException) {
                Log.w(TAG, "Couldn't fetch cameras: ${e.message}")
                if (onPhone()) return@launch
                // Keep the last ones, and ask again in a minute.
                delay(60_000)
                withContext(Dispatchers.Main) { if (camerasFor == key) camerasFor = null }
            }
        }
    }

    /** The avoid choices of the last drive you started on the phone. The car uses
     *  them too, so "no tolls" on the phone is "no tolls" in the car. */
    fun driveOptions(): TripOptions {
        val p = app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE)
        return TripOptions("drive", p.getBoolean("avoid_tolls", false), p.getBoolean("avoid_highways", false), p.getBoolean("avoid_ferries", false))
    }

    private fun rememberDriveOptions(options: TripOptions) {
        if (options.mode != "drive") return
        app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).edit()
            .putBoolean("avoid_tolls", options.tolls)
            .putBoolean("avoid_highways", options.highways)
            .putBoolean("avoid_ferries", options.ferries)
            .apply()
    }

    private fun startsHere(stops: List<Stop>, here: Location): Boolean {
        val first = stops.firstOrNull() ?: return false
        if (first.name == "Your location") return true
        if (stops.size < 2) return false
        val metres = FloatArray(1)
        Location.distanceBetween(here.latitude, here.longitude, first.lat, first.lon, metres)
        return metres[0] <= SAME_PLACE_METRES
    }

    /** Ask for the route from where you are, and go. */
    fun start(stops: List<Stop>, options: TripOptions, through: List<ThroughPoint> = emptyList()) {
        startTrip(stops, options, through, carryingOn = false)
    }

    /** Carry on with the trip that stopped (see [unfinished]), from where you are now. */
    fun carryOn() {
        val trip = _unfinished.value ?: return
        Log.i(TAG, "Carrying on with the trip that stopped: ${trip.stops.size} stop(s)")
        startTrip(trip.stops, trip.options, emptyList(), carryingOn = true)
    }

    /** Forget the trip that stopped: you don't want it. */
    fun forgetUnfinished() {
        _unfinished.value = null
    }

    private fun startTrip(stops: List<Stop>, options: TripOptions, through: List<ThroughPoint>, carryingOn: Boolean) {
        _unfinished.value = null
        if (!carryingOn) carriedOn = false
        val vm = viewModel(options)
        rememberDriveOptions(options)
        _error.value = null
        dismissArrival()
        _camera.value = CameraAlert.None
        warned.clear()
        closestSoFar.clear()
        cameras = emptyList()
        _routeCameras.value = cameras
        camerasFor = null
        vm.viewModelScope.launch(Dispatchers.IO) {
            try {
                // A fresh fix if one comes quickly. The phone's last known position
                // can be from yesterday, somewhere else entirely.
                val here = withTimeoutOrNull(12_000) {
                    locationProvider.locationUpdates(1000L).first { System.currentTimeMillis() - it.time < 60_000 }
                } ?: withTimeoutOrNull(20_000) { locationProvider.locationUpdates(1000L).first() }
                    ?: throw IllegalStateException("Waiting for GPS. Try again outside.")
                val c = core ?: return@launch
                // "Your location", or a start you're already standing at ("Home"), is
                // where the trip begins, not somewhere to drive to first.
                val rest = if (startsHere(stops, here)) stops.drop(1) else stops
                destination = rest.lastOrNull()
                multiStop = rest.size > 1
                tripStops = rest
                tripOptions = options
                reached.clear()
                endingByYou = false
                endingByCar = false
                hazards = emptyList()
                spokenHazards.clear()
                lastRemaining = 0.0
                _addedStop.value = null
                lastWarningCheck = 0L
                _hazard.value = null
                _faster.value = null
                declinedAt = 0L
                fun stopAt(s: Stop) = Waypoint(coordinate = GeographicCoordinate(s.lat, s.lon), kind = WaypointKind.BREAK)
                // The way you picked is the way into the last stop. Going through it
                // first would drive the whole route, come back, and drive it again.
                val waypoints = rest.dropLast(1).map(::stopAt) + through.map(::viaPoint) + rest.takeLast(1).map(::stopAt)
                val route = provider().fetch(here.toUserLocation(), waypoints).first()
                pinned = through
                startWatch.begin(here.latitude, here.longitude, System.currentTimeMillis())
                vm.setDestination(rest.lastOrNull()?.name)
                withContext(Dispatchers.Main) {
                    if (vm.navigationUiState.value.isNavigating()) oneAtATime.withLock { c.replaceRoute(route) } else c.startNavigation(route)
                }
                // The route's cameras follow from watch().
                liveLoop(vm)
                trafficLoop(vm)
            } catch (e: Exception) {
                Log.w(TAG, "Couldn't start the trip", e)
                _error.value = when {
                    e is IllegalStateException -> e.message
                    e is OfflineRouteUnavailable && e.outside -> "No signal, and this trip goes outside your offline areas. Try again when there's signal."
                    e is OfflineRouteUnavailable -> "No signal, and there's no way there within your offline areas. Try again when there's signal."
                    e is com.stadiamaps.ferrostar.core.InvalidStatusCodeException && e.statusCode == 422 -> "No route from here to there."
                    else -> "Couldn't get a route. Check your connection."
                }
            }
        }
    }

    private fun takeHazards(rows: org.json.JSONArray, remaining: Double) {
        hazards = List(rows.length()) { i ->
            val h = rows.getJSONObject(i)
            Hazard(
                h.getString("id"), h.getString("label"), h.optString("text"), h.optString("from").takeIf { it.isNotEmpty() && it != "null" },
                h.getDouble("lat"), h.getDouble("lon"), Math.round(h.optDouble("delay_seconds", 0.0) / 60).toInt(), h.optBoolean("closed"),
                remaining - h.getDouble("along_km") * 1000,
            )
        }
    }

    /** The next reported thing on the road ahead, spoken once as you near it. Measured
     *  along the route: a road can wind away from a place before reaching it. */
    private fun checkHazards() {
        val remaining = model?.navigationUiState?.value?.progress?.distanceRemaining ?: return
        // A new, longer way: what was ahead on the old one no longer applies.
        if (remaining > lastRemaining + 300 && lastRemaining > 0) {
            hazards = emptyList()
            lastWarningCheck = 0L
        }
        lastRemaining = remaining
        val hit = hazards.map { it to remaining - it.remainingThere }.filter { it.second > -50 && it.second < 5000 }.minByOrNull { it.second }
        _hazard.value = hit?.let { HazardAlert(it.first, it.second.coerceAtLeast(0.0).toInt()) }
        if (hit != null && spokenHazards.add(hit.first.id)) {
            val km = Math.round(hit.second / 100.0) / 10.0
            val adds = if (hit.first.delayMinutes >= 1) ", adds about ${hit.first.delayMinutes} minutes" else ""
            speak("${hit.first.label} ahead, $km kilometres$adds.")
        }
    }

    private fun voice(): NavVoice = voice ?: NavVoice(app).also { voice = it }

    private val _sound by lazy {
        val prefs = app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE)
        val saved = prefs.getString("sound", null)?.let { name -> Sound.entries.firstOrNull { it.name == name } }
        // Before there were three choices there was a mute switch.
        MutableStateFlow(saved ?: if (prefs.getBoolean("muted", false)) Sound.MUTE else Sound.ALL)
    }

    /** What's said on a trip: everything, warnings only, or nothing. */
    val soundNow: kotlinx.coroutines.flow.StateFlow<Sound> get() = _sound

    fun sound(): Sound = _sound.value

    /** You chose it, so it stays, this trip and the next, until you change it. */
    fun setSound(sound: Sound) {
        app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).edit()
            .putString("sound", sound.name).putBoolean("muted", sound == Sound.MUTE).apply()
        _sound.value = sound
        voice?.setMuted(sound != Sound.ALL)
        // Whatever was mid-sentence is no longer wanted.
        if (sound != Sound.ALL) voice?.stopAndClearQueue()
    }

    private val _speedWarning by lazy {
        val saved = app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).getString("speed_alert", null)
        MutableStateFlow(SpeedWarning.entries.firstOrNull { it.name == saved } ?: SpeedWarning.OFF)
    }

    /** Beep when you go over the limit: off, or how far over. */
    val speedWarningNow: kotlinx.coroutines.flow.StateFlow<SpeedWarning> get() = _speedWarning

    fun setSpeedWarning(choice: SpeedWarning) {
        app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).edit().putString("speed_alert", choice.name).apply()
        _speedWarning.value = choice
        speeding.reset()
    }

    private val speeding = SpeedAlert()

    // ---- Speed cameras on the map (the ones the map data knows; see CameraPins)
    private val _routeCameras = MutableStateFlow<List<Camera>>(emptyList())
    val routeCameras = _routeCameras.asStateFlow()
    private val _nearbyCameras = MutableStateFlow<List<Camera>>(emptyList())
    val nearbyCameras = _nearbyCameras.asStateFlow()
    @Volatile private var nearbyFor: Pair<Int, Int>? = null

    private val _showCameras by lazy {
        MutableStateFlow(app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).getBoolean("cameras", true))
    }

    /** Speed cameras: shown on the map and warned about on a trip, or neither. */
    val showCamerasNow: kotlinx.coroutines.flow.StateFlow<Boolean> get() = _showCameras

    fun setShowCameras(on: Boolean) {
        app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE).edit().putBoolean("cameras", on).apply()
        _showCameras.value = on
        if (!on) _camera.value = CameraAlert.None
    }

    /** The cameras around the square you're in, from your server, or with no signal the
     *  ones downloaded with your offline areas. Asked once per square. */
    suspend fun loadNearbyCameras(cell: Pair<Int, Int>) {
        if (cell == nearbyFor) return
        nearbyFor = cell
        val box = CameraPins.box(cell)
        val found = withContext(Dispatchers.IO) {
            val downloaded = java.io.File(Offline.store(app).baseDir, "cameras.json")
            fun onPhone(): List<Camera>? = if (downloaded.isFile) CameraPins.inBox(OfflineCameras.all(downloaded), box) else null
            if (!Offline.online(app)) onPhone()
            else runCatching { Maps.camerasIn(app, box) }.getOrElse {
                Log.w(TAG, "Couldn't fetch the cameras around here: ${it.message}")
                onPhone()
            }
        }
        if (found == null) {
            // Nothing to show them from: this square is asked for again next time.
            if (nearbyFor == cell) nearbyFor = null
            return
        }
        if (nearbyFor == cell) _nearbyCameras.value = found
    }

    /** Your speed and the road's limit just now, on a trip or just driving: a beep when
     *  you go over by more than you allowed. Muted means no beep; "Alerts only" beeps. */
    fun speedNow(kmh: Double?, limit: Int?) {
        val over = _speedWarning.value.over
        if (over == null) return
        if (!speeding.check(kmh, limit, over, android.os.SystemClock.elapsedRealtime())) return
        if (sound() == Sound.MUTE) return
        voice().beep("promptly-beep-${utterances.incrementAndGet()}")
    }

    // ---- Share this trip ------------------------------------------------------------

    /** Someone on your Promptly a trip can be shared with. */
    data class Person(val id: String, val name: String)

    private val _sharedWith = MutableStateFlow<List<Person>>(emptyList())

    /** Who's watching the trip you're on. Empty when it isn't shared. */
    val sharedWith = _sharedWith.asStateFlow()

    /** People to pick from: suggestions, or whoever matches what you typed. */
    suspend fun peopleToShareWith(query: String): List<Person> = withContext(Dispatchers.IO) {
        val found = Maps.get(app, "/api/maps/trip/people?q=" + java.net.URLEncoder.encode(query.trim(), "UTF-8"), timeoutSeconds = 15)
        val rows = found.optJSONArray("people") ?: return@withContext emptyList()
        (0 until rows.length()).map { rows.getJSONObject(it) }.map { Person(it.getString("user_id"), it.optString("name", "Someone")) }
    }

    /** Let these people see where you are and when you'll arrive, until this trip ends.
     *  They're sent a notification. Throws when it couldn't be done (no signal, say). */
    suspend fun shareTrip(people: List<Person>) {
        val vm = model
        val state = vm?.navigationUiState?.value
        val at = state?.location
        val body = JSONObject().put("user_ids", org.json.JSONArray(people.map { it.id }))
        (state?.destination ?: destination?.name)?.takeIf { it.isNotBlank() && it != "Destination" }?.let { body.put("destination", it) }
        state?.progress?.let { body.put("eta", Instant.now().plusSeconds(it.durationRemaining.toLong()).toString()) }
        at?.let { body.put("lat", it.coordinates.lat).put("lon", it.coordinates.lng) }
        val answer = withContext(Dispatchers.IO) {
            // Remembered first: if the answer is lost, ending the trip still ends the sharing.
            tripPrefs().edit().putBoolean("trip_shared", true).apply()
            Maps.send(app, "PUT", "/api/maps/trip/share", body, timeoutSeconds = 15)
        }
        val rows = answer.optJSONArray("sharing_with")
        _sharedWith.value = if (rows == null) people else (0 until rows.length()).map { rows.getJSONObject(it) }.map { Person(it.getString("user_id"), it.optString("name", "Someone")) }
        tripPrefs().edit().putString("trip_last", org.json.JSONArray(people.map { JSONObject().put("id", it.id).put("name", it.name) }).toString()).apply()
        // Positions go every half minute from now, not whenever the slow check comes round.
        if (vm != null && vm.navigationUiState.value.isNavigating()) liveLoop(vm)
    }

    /** Who you shared your last trip with: ticked for you next time. */
    fun lastSharedWith(): List<Person> = runCatching {
        val rows = org.json.JSONArray(tripPrefs().getString("trip_last", "[]"))
        (0 until rows.length()).map { rows.getJSONObject(it) }.map { Person(it.getString("id"), it.getString("name")) }
    }.getOrDefault(emptyList())

    private fun tripPrefs() = app.getSharedPreferences("maps_nav", Context.MODE_PRIVATE)

    /** The trip's over, or you stopped sharing it: nobody it was shared with sees you any
     *  more. Tried until it works (the server also ends it by itself a while after you
     *  were due, if the phone never gets through). */
    fun endTripShare() {
        _sharedWith.value = emptyList()
        if (!tripPrefs().getBoolean("trip_shared", false)) return
        endShareJob?.cancel()
        endShareJob = watching.launch(Dispatchers.IO) {
            repeat(20) { attempt ->
                val ended = runCatching { Maps.send(app, "DELETE", "/api/maps/trip/share", JSONObject(), timeoutSeconds = 15) }.isSuccess
                if (ended) {
                    tripPrefs().edit().putBoolean("trip_shared", false).apply()
                    return@launch
                }
                delay(if (attempt < 5) 10_000L else 60_000L)
            }
        }
    }

    private var endShareJob: Job? = null

    /** The car's mute button: directions on or everything off. */
    fun setMuted(muted: Boolean) = setSound(if (muted) Sound.MUTE else Sound.ALL)

    /** Warn once for each camera ahead. */
    fun onLocation(lat: Double, lon: Double) {
        // Anything else that switched it back on doesn't get to decide.
        voice?.let { if (it.isMuted != (sound() != Sound.ALL)) it.setMuted(sound() != Sound.ALL) }
        checkHazards()
        if (!_showCameras.value) {
            _camera.value = CameraAlert.None
            return
        }
        val point = FloatArray(1)
        var nearest: Pair<Camera, Float>? = null
        for (c in cameras) {
            Location.distanceBetween(lat, lon, c.lat, c.lon, point)
            val closest = closestSoFar[c]
            if (closest == null || point[0] < closest) closestSoFar[c] = point[0]
            // Getting further away again: you've gone past it.
            val passed = closest != null && point[0] > closest + 30f
            if (!passed && point[0] < (nearest?.second ?: 500f)) nearest = c to point[0]
        }
        val hit = nearest
        if (hit == null) {
            _camera.value = CameraAlert.None
            return
        }
        val limit = hit.first.maxSpeed?.toInt()
        val alert = CameraAlert.Ahead(hit.second.toInt(), limit)
        _camera.value = alert
        if (warned.add(hit.first)) {
            speak(if (limit != null) "Speed camera ahead. $limit limit." else "Speed camera ahead.")
            _cameraWarning.tryEmit(alert)
        }
    }

    private val utterances = java.util.concurrent.atomic.AtomicInteger()

    /** An answer you asked for, so it's spoken even with directions muted. */
    fun say(text: String, done: (() -> Unit)? = null) {
        talk(text, done)
    }

    /** You've moved on: stop saying it. */
    fun hush() {
        SpokenAnswer.stop()
        voice?.stopAndClearQueue()
    }

    /** Are you being given directions right now? */
    fun onTrip(): Boolean = model?.navigationUiState?.value?.isNavigating() == true

    // A warning (camera, hazard, faster route): said unless you've muted everything.
    private fun speak(text: String) {
        if (sound() == Sound.MUTE) return
        talk(text)
    }

    /** A direction or warning is being said, or is about to be: the car's Talk answer
     *  waits for it (WP-T8). The trip's one voice ([NavVoice]) says both, and knows
     *  when it has finished; muted directions aren't said, so nothing waits for them. */
    fun promptPlaying(): Boolean = voice?.speaking == true

    /** Metres to the next turn on a trip, else null. */
    fun metresToTurn(): Double? {
        val state = model?.navigationUiState?.value ?: return null
        if (!state.isNavigating()) return null
        return state.progress?.distanceToNextManeuver
    }

    /** The trip, for Talk (WP-T8): sent before each turn so "how long to go?" and
     *  "add a stop for fuel" use the real trip. The position and the road ahead are
     *  for the server's own look-ups; the model never sees them. Null with no trip. */
    fun tripForTalk(): JSONObject? {
        val state = model?.navigationUiState?.value ?: return null
        val progress = state.progress
        if (!state.isNavigating() || progress == null) return null
        val to = destination ?: return null
        val traffic = _traffic.value
        val arrive = arriveAt(progress.durationRemaining)
        val out = JSONObject()
            .put("to", JSONObject().put("name", to.name).put("lat", to.lat).put("lon", to.lon))
            .put("arrive_at", arrive.toString())
            .put("left_s", progress.durationRemaining.toLong())
            .put("left_m", progress.distanceRemaining.toLong())
            .put("delay_min", traffic?.addsMinutes ?: 0)
        _addedStop.value?.let { out.put("next_stop", it.name) }
        state.location?.let { at -> out.put("lat", at.coordinates.lat).put("lon", at.coordinates.lng) }
        val line = roadAhead(state)
        if (line.size >= 2) out.put("shape", Maps.encodeShape(line))
        return out
    }

    private fun talk(text: String, done: (() -> Unit)? = null) {
        voice().say(text, "promptly-${utterances.incrementAndGet()}", done)
    }

    /** The stops you've come within reach of, so carrying on doesn't send you back to them. */
    private fun noteReached(lat: Double, lon: Double) {
        if (tripStops.size < 2) return
        val metres = FloatArray(1)
        tripStops.forEachIndexed { i, s ->
            if (i in reached) return@forEachIndexed
            Location.distanceBetween(lat, lon, s.lat, s.lon, metres)
            if (metres[0] <= REACHED_METRES) reached.add(i)
        }
    }

    /** The trip ended without arriving. Ended by you: nothing to do. Otherwise it's kept
     *  to carry on with, and said why in the log (the car screen used to go quiet, with
     *  nothing on it to start again). One that stopped by itself is picked up again once. */
    private fun stoppedEarly() {
        val byYou = endingByYou
        val byCar = endingByCar
        endingByYou = false
        endingByCar = false
        if (byYou) return
        val options = tripOptions ?: return
        val left = tripStops.filterIndexed { i, _ -> i !in reached }.ifEmpty { tripStops.takeLast(1) }
        if (left.isEmpty()) return
        Log.w(TAG, if (byCar) "The car asked P Maps to stop the trip" else "The trip stopped by itself, without arriving")
        _unfinished.value = Unfinished(left, options)
        if (!byCar && !carriedOn) {
            carriedOn = true
            watching.launch {
                delay(CARRY_ON_AFTER_MS)
                if (_unfinished.value != null && !onTrip()) carryOn()
            }
        }
    }

    /** You're there: both screens say so, whichever started the trip. */
    fun arrivedNow() {
        if (_arrived.value) return
        // You're there: the people watching this trip have seen what they needed.
        endTripShare()
        arrivedAt = destination?.name?.takeIf { it.isNotBlank() && it != "Destination" }
        _arrived.value = true
        cameras = emptyList()
        _routeCameras.value = cameras
        _camera.value = CameraAlert.None
        _hazard.value = null
        arrivalJob?.cancel()
        arrivalJob = watching.launch {
            delay(ARRIVAL_ENDS_AFTER_MS)
            if (_arrived.value) {
                stop()
                dismissArrival()
            }
        }
    }

    fun dismissArrival() {
        arrivalJob?.cancel()
        arrivalJob = null
        _arrived.value = false
    }

    /** "Save where I parked", from the arrival screen on the phone or in the car: now, or
     *  with no signal kept on the phone and sent when there's a connection. */
    suspend fun parkHere(): Parking.Saved = withContext(Dispatchers.IO) {
        val at = lastFix ?: return@withContext Parking.Saved.NO
        Parking.save(app, at.coordinates.lat, at.coordinates.lng, "manual")
    }

    /** Done with the trip you arrived at. */
    fun finishArrival() {
        stop()
        dismissArrival()
    }

    private fun provider(): HybridRouteProvider = routes ?: HybridRouteProvider(app, ::routed, ::unrouted).also { routes = it }

    /** A route arrived, from the server or the phone. */
    private fun routed(source: RouteSource, reroute: Boolean) {
        Log.i(TAG, "Route from the ${source.name.lowercase()}${if (reroute) " after a wrong turn" else ""}")
        _routeSource.value = source
        _noSignal.value = source == RouteSource.PHONE
        _offRoute.value = null
        offRouteSaid = false
        if (reroute) {
            // What was known about traffic was for the old way. Ask about this one shortly.
            _traffic.value = null
            _faster.value = null
            rerouted.value++
        }
    }

    /** No route from the server, and the phone can't make one here. */
    private fun unrouted(e: OfflineRouteUnavailable, reroute: Boolean) {
        Log.i(TAG, "No route offline: ${e.message} ${e.missing}")
        _noSignal.value = true
        if (!reroute) return
        // Ferrostar asks again as you drive, and picks you up when you're back on the route.
        _offRoute.value = OFF_ROUTE
        if (!offRouteSaid) {
            offRouteSaid = true
            speak(OFF_ROUTE)
        }
    }

    /** Off the route, with nothing downloaded to find a new one with. */
    const val OFF_ROUTE = "You're off the route. Head back to it, and I'll find a new one when there's signal."

    private fun viaPoint(p: ThroughPoint): Waypoint {
        // Its direction of travel, so it lands on the right side of the road.
        val properties = p.heading?.let { JSONObject().put("heading", it).put("heading_tolerance", 45).toString().toByteArray() }
        return Waypoint(coordinate = GeographicCoordinate(p.lat, p.lon), kind = WaypointKind.VIA, properties = properties)
    }

    /** Go somewhere on the way to where you're going. */
    fun addStop(stop: Stop) {
        val to = destination ?: return
        reroute(listOf(stop, to), "Couldn't add that stop.") {
            multiStop = true
            _addedStop.value = stop
        }
    }

    fun removeStop() {
        val to = destination ?: return
        if (_addedStop.value == null) return
        reroute(listOf(to), "Couldn't take that stop off.") {
            multiStop = false
            _addedStop.value = null
        }
    }

    private fun reroute(stops: List<Stop>, failed: String, then: () -> Unit) {
        val c = core ?: return
        val vm = model ?: return
        vm.viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val here = vm.navigationUiState.value.location ?: return@launch
                val route = provider().fetch(here, stops.map { Waypoint(coordinate = GeographicCoordinate(it.lat, it.lon), kind = WaypointKind.BREAK) }).first()
                pinned = emptyList()
                withContext(Dispatchers.Main) { oneAtATime.withLock { c.replaceRoute(route) } }
                then()
                hazards = emptyList()
                lastWarningCheck = 0L
                trafficLoop(vm)
            }.onFailure {
                Log.w(TAG, "Couldn't change the route", it)
                _error.value = failed
                say(failed)
            }
        }
    }

    /** The road left to drive, and where you are, for looking along it. */
    fun ahead(): Triple<String, Stop, Stop>? {
        val state = model?.navigationUiState?.value ?: return null
        val to = destination ?: return null
        val at = state.location ?: return null
        val line = roadAhead(state)
        if (line.size < 2) return null
        return Triple(Maps.encodeShape(line), Stop(at.coordinates.lat, at.coordinates.lng, "You"), to)
    }

    /** What your server needs to know to answer you. */
    fun assistantState(): JSONObject {
        val body = JSONObject()
        val clock = java.time.format.DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH)
        val zone = java.time.ZoneId.systemDefault()
        body.put("now", java.time.ZonedDateTime.now(zone).format(java.time.format.DateTimeFormatter.ofPattern("EEE d MMM yyyy, h:mm a", Locale.ENGLISH)))
        val state = model?.navigationUiState?.value ?: return body
        state.location?.let { at ->
            body.put("lat", at.coordinates.lat).put("lon", at.coordinates.lng)
            at.courseOverGround?.let { body.put("heading", it.degrees.toInt()) }
        }
        val progress = state.progress
        if (!state.isNavigating() || progress == null) return body
        val line = roadAhead(state)
        if (line.size >= 2) body.put("shapes", org.json.JSONArray().put(Maps.encodeShape(line)))
        body.put("seconds", progress.durationRemaining).put("km", progress.distanceRemaining / 1000.0)
        destination?.let { body.put("to", JSONObject().put("lat", it.lat).put("lon", it.lon).put("name", it.name)) }
        val traffic = _traffic.value
        val arrive = arriveAt(progress.durationRemaining)
        body.put("arrive", arrive.atZone(zone).format(clock))
        traffic?.let { body.put("adds_minutes", it.addsMinutes) }
        _addedStop.value?.let { body.put("added_stop", it.name) }
        return body
    }

    /** Carry out what the assistant decided. */
    fun act(action: JSONObject) {
        fun stop(): Stop? = action.optJSONObject("stop")?.let { Stop(it.getDouble("lat"), it.getDouble("lon"), it.optString("name", "Stop")) }
        when (action.optString("type")) {
            "add_stop" -> stop()?.let(::addStop)
            "remove_stop" -> removeStop()
            "go" -> stop()?.let { start(listOf(it), lastOptions ?: driveOptions()) }
            "end_trip" -> this.stop()
        }
    }

    /** Take the quicker way that was offered. */
    fun takeFaster() {
        val offer = _faster.value ?: return
        val to = destination ?: return
        val c = core ?: return
        val vm = model ?: return
        _faster.value = null
        vm.viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val here = vm.navigationUiState.value.location ?: return@launch
                val waypoints = offer.through.map(::viaPoint) + Waypoint(coordinate = GeographicCoordinate(to.lat, to.lon), kind = WaypointKind.BREAK)
                val route = provider().fetch(here, waypoints).first()
                pinned = offer.through
                withContext(Dispatchers.Main) { oneAtATime.withLock { c.replaceRoute(route) } }
                speak("Taking the faster route.")
                // Traffic on the new road, right away.
                trafficLoop(vm)
            }.onFailure {
                Log.w(TAG, "Couldn't change route", it)
                _error.value = "Couldn't change route. Staying on this one."
            }
        }
    }

    /** No thanks: don't ask again for a while, unless it gets much better. */
    fun declineFaster() {
        declinedSaves = _faster.value?.savesMinutes ?: 0
        declinedAt = System.currentTimeMillis()
        _faster.value = null
    }

    private fun offerFaster(found: JSONObject?) {
        if (found == null) {
            _faster.value = null
            return
        }
        val saves = Math.round(found.getDouble("saves_seconds") / 60).toInt()
        val reason = found.optString("reason").takeIf { it.isNotEmpty() && it != "null" }
        val quiet = System.currentTimeMillis() - declinedAt < 600_000
        if (quiet && reason == null && saves < declinedSaves + 3) return
        val rows = found.optJSONArray("through")
        val through = List(rows?.length() ?: 0) { i ->
            val p = rows!!.getJSONObject(i)
            ThroughPoint(p.getDouble("lat"), p.getDouble("lon"), if (p.isNull("heading")) null else p.getInt("heading"))
        }
        val isNew = _faster.value == null
        _faster.value = FasterRoute(saves, found.optString("via_name").takeIf { it.isNotEmpty() && it != "null" }, through, reason)
        if (isNew) speak(if (reason != null) "$reason. There's a way around it." else "A faster route is available. It saves $saves minutes.")
    }

    // A check going wrong costs that check, never the drive.
    private val keepDriving = kotlinx.coroutines.CoroutineExceptionHandler { _, e -> Log.w(TAG, "Background check stopped", e) }

    /** Ask your server about traffic on the road ahead every few minutes. Only
     *  your server is told where you're going. */
    private fun trafficLoop(vm: TripModel) {
        trafficJob?.cancel()
        _traffic.value = null
        trafficJob = vm.viewModelScope.launch(Dispatchers.IO + keepDriving) {
            var asked = false
            while (isActive) {
                val reroutes = rerouted.value
                val askedAt = System.currentTimeMillis()
                val state = vm.navigationUiState.value
                val progress = state.progress
                if (!state.isNavigating() || progress == null) break
                val ahead = roadAhead(state)
                if (ahead.size >= 2) {
                    val body = JSONObject()
                        .put("shapes", org.json.JSONArray().put(Maps.encodeShape(ahead)))
                        .put("seconds", progress.durationRemaining)
                        .put("km", progress.distanceRemaining / 1000.0)
                    val to = destination
                    val at = state.location
                    asked = at != null
                    if (to != null && at != null && !multiStop) {
                        body.put("lat", at.coordinates.lat).put("lon", at.coordinates.lng)
                            .put("to", JSONObject().put("lat", to.lat).put("lon", to.lon).put("name", to.name))
                            .put("mode", lastOptions?.mode ?: "drive")
                        at.courseOverGround?.let { body.put("heading", it.degrees.toInt()) }
                    }
                    // Incident checks are scarce: every 10 minutes, not every traffic check.
                    val checkWarnings = System.currentTimeMillis() - lastWarningCheck >= 600_000
                    if (checkWarnings) body.put("warnings", true)
                    if (!Offline.online(app)) {
                        // No signal: nothing to ask, nothing queued. Said on the screen.
                        _noSignal.value = true
                        _traffic.value = null
                        _faster.value = null
                    } else runCatching {
                        val answer = Maps.send(app, "POST", "/api/maps/traffic/route", body)
                        val found = answer.optJSONObject("traffic")
                        _traffic.value = found?.let {
                            val rows = it.optJSONArray("jams")
                            val jams = List(rows?.length() ?: 0) { i ->
                                val j = rows!!.getJSONObject(i)
                                val line = j.getJSONArray("line")
                                Jam(j.getString("kind"), List(line.length()) { k -> line.getJSONArray(k).let { p -> p.getDouble(0) to p.getDouble(1) } })
                            }
                            TrafficNow(Math.round(it.getDouble("adds_seconds") / 60).toInt(), Instant.now().plusSeconds(it.getLong("seconds")), jams)
                        }?.takeIf { t -> TripClock.believable(java.time.Duration.between(t.at, t.arriveAt).seconds, progress.durationRemaining) }
                        offerFaster(answer.optJSONObject("faster"))
                        if (checkWarnings) {
                            lastWarningCheck = System.currentTimeMillis()
                            answer.optJSONArray("incidents")?.let { takeHazards(it, progress.distanceRemaining) }
                        }
                        _noSignal.value = false
                    }.onFailure {
                        Log.w(TAG, "Traffic check failed: ${it.message}")
                        // Couldn't reach the server at all (not an answer it gave): no signal.
                        if (it is java.io.IOException && it.message?.startsWith("Server said") != true) {
                            _noSignal.value = true
                            _traffic.value = null
                        }
                    }
                }
                // No position yet means no faster-route check: try again soon. No signal: look
                // again soon, so traffic's back shortly after the signal is.
                val ready = vm.navigationUiState.value.location != null && asked && !_noSignal.value
                val kmLeft = (vm.navigationUiState.value.progress?.distanceRemaining ?: 0.0) / 1000.0
                var next = System.currentTimeMillis() + TrafficPace.pause(ready, kmLeft, _traffic.value?.addsMinutes)
                var seen = reroutes
                while (isActive) {
                    val left = next - System.currentTimeMillis()
                    if (left <= 0) break
                    // A new route after a wrong turn: don't sit on the old pace.
                    val moved = withTimeoutOrNull(left) { rerouted.first { it != seen } } ?: break
                    seen = moved
                    next = TrafficPace.afterReroute(System.currentTimeMillis(), askedAt, next)
                }
            }
        }
    }

    /** Tell the people you're sharing with, while there are any. */
    private fun liveLoop(vm: TripModel) {
        liveJob?.cancel()
        liveJob = vm.viewModelScope.launch(Dispatchers.IO + keepDriving) {
            while (isActive) {
                val state = vm.navigationUiState.value
                val at = state.location
                if (!state.isNavigating() || at == null) break
                if (!Offline.online(app)) {
                    // Paused: the next point goes when there's signal again.
                    delay(15_000)
                    continue
                }
                val body = JSONObject()
                    .put("lat", at.coordinates.lat)
                    .put("lon", at.coordinates.lng)
                    .put("speed", at.speed?.value ?: JSONObject.NULL)
                    .put("destination", state.destination ?: JSONObject.NULL)
                state.progress?.let { body.put("eta", Instant.now().plusSeconds(it.durationRemaining.toLong()).toString()) }
                val sharing = runCatching { Maps.send(app, "POST", "/api/maps/live", body).optBoolean("sharing") }.getOrDefault(true)
                delay(if (sharing) 30_000 else 300_000)
            }
        }
    }

    /** End the trip. [byYou]: you ended it (End, the phone's exit, arriving). Otherwise the
     *  car asked to stop it, and it's kept to carry on with ([unfinished]). */
    fun stop(byYou: Boolean = true) {
        if (onTrip()) {
            endingByYou = byYou
            endingByCar = !byYou
        }
        if (byYou) _unfinished.value = null
        _addedStop.value = null
        _routeSource.value = null
        _offRoute.value = null
        _noSignal.value = false
        // The offline engine's memory back, until the next trip needs it.
        runCatching { Offline.router(app).release() }
        liveJob?.cancel()
        endTripShare()
        speeding.reset()
        trafficJob?.cancel()
        _traffic.value = null
        _faster.value = null
        hazards = emptyList()
        _hazard.value = null
        cameras = emptyList()
        _routeCameras.value = cameras
        camerasFor = null
        cameraJob?.cancel()
        _camera.value = CameraAlert.None
        model?.stopNavigation()
        // Nothing left to say about a trip that's over, and the music comes back up.
        voice?.stopAndClearQueue()
        _ended.tryEmit(Unit)
    }
}

/** The trip's state, with your own location shown before it starts. */
class TripModel(core: FerrostarCore) : DefaultNavigationViewModel(core, valhallaExtendedOSRMAnnotationPublisher()) {
    private val ferrostar = core

    override fun toggleMute() {
        val observer = ferrostar.spokenInstructionObserver ?: return
        Nav.setMuted(!observer.isMuted)
    }

    override fun stopNavigation() {
        ferrostar.stopNavigation()
    }
}
