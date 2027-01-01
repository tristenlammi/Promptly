// A small browser on Apple's engine. With TRIAL set it tries things by itself and writes down what
// it saw; without, it is a window a person can browse in.
import AppKit
import WebKit

let env = ProcessInfo.processInfo.environment
let outDir = URL(fileURLWithPath: env["TRIAL_OUT"] ?? NSTemporaryDirectory())
var results: [[String: Any]] = []

func say(_ s: String) { print(s); fflush(stdout) }
func note(_ name: String, _ ok: Bool?, _ detail: Any? = nil) {
  let d = detail.map { "\($0)" } ?? ""
  results.append(["name": name, "ok": ok as Any? ?? NSNull(), "detail": d])
  say("\(ok == nil ? "NOTE" : ok! ? "PASS" : "FAIL")  \(name)  \(d.prefix(900))")
}
func writeJSON(_ o: Any, _ name: String) {
  if let d = try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .fragmentsAllowed]) { try? d.write(to: outDir.appendingPathComponent(name)) }
}
func pause(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1e9)) }

@MainActor final class Tab: NSObject, WKWebExtensionTab {
  let view: WKWebView
  weak var win: Win?
  init(_ view: WKWebView) { self.view = view }
  func window(for context: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { win }
  func indexInWindow(for context: WKWebExtensionContext) -> Int { win?.list.firstIndex { $0 === self } ?? 0 }
  func webView(for context: WKWebExtensionContext) -> WKWebView? { view }
  func title(for context: WKWebExtensionContext) -> String? { view.title }
  func url(for context: WKWebExtensionContext) -> URL? { view.url }
  func isLoadingComplete(for context: WKWebExtensionContext) -> Bool { !view.isLoading }
  func isSelected(for context: WKWebExtensionContext) -> Bool { win?.front === self }
  func activate(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) { win?.show(self); completionHandler(nil) }
  func close(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) { win?.drop(self); completionHandler(nil) }
}

@MainActor final class Win: NSObject, WKWebExtensionWindow {
  let ns: NSWindow
  let small: Bool
  weak var host: Host?
  var list: [Tab] = []
  var front: Tab?
  init(_ host: Host, small: Bool = false, size: NSSize = NSSize(width: 1000, height: 700)) {
    self.host = host
    self.small = small
    ns = NSWindow(contentRect: NSRect(origin: NSPoint(x: 60, y: 60), size: size), styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
    ns.isReleasedWhenClosed = false
    super.init()
    ns.makeKeyAndOrderFront(nil)
  }
  func add(_ t: Tab) {
    t.win = self
    list.append(t)
    host?.controller.didOpenTab(t)
    show(t)
  }
  func show(_ t: Tab) {
    let was = front
    front?.view.removeFromSuperview()
    front = t
    t.view.frame = ns.contentView!.bounds
    t.view.autoresizingMask = [.width, .height]
    ns.contentView!.addSubview(t.view, positioned: .below, relativeTo: nil)
    host?.controller.didActivateTab(t, previousActiveTab: was)
  }
  func drop(_ t: Tab) {
    list.removeAll { $0 === t }
    t.view.removeFromSuperview()
    host?.controller.didCloseTab(t, windowIsClosing: list.isEmpty)
    if let next = list.last { if front === t { show(next) } } else { shut() }
  }
  func shut() {
    guard let host, host.windows.contains(where: { $0 === self }) else { return }
    host.windows.removeAll { $0 === self }
    host.controller.didCloseWindow(self)
    ns.orderOut(nil)
  }
  func tabs(for context: WKWebExtensionContext) -> [any WKWebExtensionTab] { list }
  func activeTab(for context: WKWebExtensionContext) -> (any WKWebExtensionTab)? { front }
  func windowType(for context: WKWebExtensionContext) -> WKWebExtension.WindowType { small ? .popup : .normal }
  func windowState(for context: WKWebExtensionContext) -> WKWebExtension.WindowState { .normal }
  func isPrivate(for context: WKWebExtensionContext) -> Bool { false }
  func frame(for context: WKWebExtensionContext) -> CGRect { ns.frame }
  func screenFrame(for context: WKWebExtensionContext) -> CGRect { ns.screen?.frame ?? .zero }
  func focus(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) { ns.makeKeyAndOrderFront(nil); completionHandler(nil) }
  func close(for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) { shut(); completionHandler(nil) }
}

/** One profile: its own cookies and its own copy of the extensions. */
@MainActor final class Host: NSObject, WKWebExtensionControllerDelegate, WKUIDelegate, WKNavigationDelegate {
  let controller: WKWebExtensionController
  let store: WKWebsiteDataStore
  var windows: [Win] = []
  var popup: WKWebExtension.Action?
  var openedByExtension: [String] = []

  init(id: UUID?) {
    store = id.map { WKWebsiteDataStore(forIdentifier: $0) } ?? .nonPersistent()
    let c = id.map { WKWebExtensionController.Configuration(identifier: $0) } ?? .nonPersistent()
    c.defaultWebsiteDataStore = store
    controller = WKWebExtensionController(configuration: c)
    super.init()
    controller.delegate = self
  }
  static let agent: String = {
    let v = Bundle(path: "/Applications/Safari.app")?.infoDictionary?["CFBundleShortVersionString"] as? String ?? "26.0"
    return "Version/\(v) Safari/605.1.15"
  }()
  func setting() -> WKWebViewConfiguration {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = store
    c.webExtensionController = controller
    c.applicationNameForUserAgent = Host.agent
    c.preferences.isElementFullscreenEnabled = true
    c.preferences.javaScriptCanOpenWindowsAutomatically = true
    return c
  }
  func view(_ c: WKWebViewConfiguration? = nil) -> WKWebView {
    let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 700), configuration: c ?? setting())
    v.uiDelegate = self
    v.navigationDelegate = self
    v.isInspectable = true
    return v
  }
  @discardableResult func window(small: Bool = false, size: NSSize = NSSize(width: 1000, height: 700)) -> Win {
    let w = Win(self, small: small, size: size)
    windows.append(w)
    controller.didOpenWindow(w)
    controller.didFocusWindow(w)
    return w
  }
  func add(_ folder: URL, id: String, base: String) async throws -> WKWebExtensionContext {
    let e = try await WKWebExtension(resourceBaseURL: folder)
    for x in e.errors { note("\(id): what the engine says of the manifest", nil, x.localizedDescription) }
    let c = WKWebExtensionContext(for: e)
    c.uniqueIdentifier = id
    c.baseURL = URL(string: "webkit-extension://\(base)/")!
    c.isInspectable = true
    for p in e.requestedPermissions.union(e.optionalPermissions) { c.setPermissionStatus(.grantedExplicitly, for: p) }
    for m in e.allRequestedMatchPatterns.union(e.optionalPermissionMatchPatterns) { c.setPermissionStatus(.grantedExplicitly, for: m) }
    try controller.load(c)
    try await c.loadBackgroundContent()
    for x in c.errors { note("\(id): what went wrong as it started", nil, x.localizedDescription) }
    return c
  }

  // What the extension asks of a browser.
  func webExtensionController(_ controller: WKWebExtensionController, openWindowsFor extensionContext: WKWebExtensionContext) -> [any WKWebExtensionWindow] { windows }
  func webExtensionController(_ controller: WKWebExtensionController, focusedWindowFor extensionContext: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { windows.first }
  func webExtensionController(_ controller: WKWebExtensionController, openNewTabUsing configuration: WKWebExtension.TabConfiguration, for extensionContext: WKWebExtensionContext, completionHandler: @escaping ((any WKWebExtensionTab)?, (any Error)?) -> Void) {
    let own = configuration.url?.scheme == "webkit-extension"
    let t = Tab(view(own ? extensionContext.webViewConfiguration : nil))
    openedByExtension.append("tab \(configuration.url?.absoluteString ?? "-")")
    (windows.first ?? window()).add(t)
    if let u = configuration.url { t.view.load(URLRequest(url: u)) }
    completionHandler(t, nil)
  }
  func webExtensionController(_ controller: WKWebExtensionController, openNewWindowUsing configuration: WKWebExtension.WindowConfiguration, for extensionContext: WKWebExtensionContext, completionHandler: @escaping ((any WKWebExtensionWindow)?, (any Error)?) -> Void) {
    openedByExtension.append("window \(configuration.tabURLs.map(\.absoluteString))")
    let w = window(small: configuration.windowType == .popup, size: NSSize(width: 420, height: 440))
    for u in configuration.tabURLs {
      let t = Tab(view(u.scheme == "webkit-extension" ? extensionContext.webViewConfiguration : nil))
      w.add(t)
      t.view.load(URLRequest(url: u))
    }
    completionHandler(w, nil)
  }
  func webExtensionController(_ controller: WKWebExtensionController, promptForPermissions permissions: Set<WKWebExtension.Permission>, in tab: (any WKWebExtensionTab)?, for extensionContext: WKWebExtensionContext, completionHandler: @escaping (Set<WKWebExtension.Permission>, Date?) -> Void) { completionHandler(permissions, nil) }
  func webExtensionController(_ controller: WKWebExtensionController, promptForPermissionToAccess urls: Set<URL>, in tab: (any WKWebExtensionTab)?, for extensionContext: WKWebExtensionContext, completionHandler: @escaping (Set<URL>, Date?) -> Void) { completionHandler(urls, nil) }
  func webExtensionController(_ controller: WKWebExtensionController, promptForPermissionMatchPatterns matchPatterns: Set<WKWebExtension.MatchPattern>, in tab: (any WKWebExtensionTab)?, for extensionContext: WKWebExtensionContext, completionHandler: @escaping (Set<WKWebExtension.MatchPattern>, Date?) -> Void) { completionHandler(matchPatterns, nil) }
  func webExtensionController(_ controller: WKWebExtensionController, presentActionPopup action: WKWebExtension.Action, for context: WKWebExtensionContext, completionHandler: @escaping ((any Error)?) -> Void) {
    popup = action
    completionHandler(nil)
  }

  // A site opening a window of its own.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    let v = view(configuration)
    let w = window(small: true, size: NSSize(width: 520, height: 640))
    w.add(Tab(v))
    return v
  }
  func webViewDidClose(_ webView: WKWebView) {
    for w in windows { if let t = w.list.first(where: { $0.view === webView }) { w.drop(t) } }
  }
}

@MainActor func js(_ v: WKWebView, _ body: String, _ args: [String: Any] = [:], world: WKContentWorld = .page) async -> Any? {
  do { return try await v.callAsyncJavaScript(body, arguments: args, in: nil, contentWorld: world) } catch {
    let e = error as NSError
    return "ERR \(e.userInfo["WKJavaScriptExceptionMessage"] ?? e.localizedDescription)"
  }
}
@MainActor func until(_ seconds: Double, _ f: @MainActor () async -> Bool) async -> Bool {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end { if await f() { return true }; await pause(0.2) }
  return false
}
@MainActor func go(_ v: WKWebView, _ url: String) async {
  v.load(URLRequest(url: URL(string: url)!))
  await pause(0.3)
  if !(await until(20) { !v.isLoading }) { note("loading \(url)", false, "still loading after 20 s") }
  await pause(0.3)
}
@MainActor func shot(_ v: WKWebView, _ name: String) async {
  guard let img = try? await v.takeSnapshot(configuration: nil), let t = img.tiffRepresentation, let b = NSBitmapImageRep(data: t), let png = b.representation(using: .png, properties: [:]) else { return note("picture \(name)", false) }
  try? png.write(to: outDir.appendingPathComponent(name + ".png"))
}
/** The screen as it is, with everything that lies on top of each other. */
func screen(_ name: String) {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", outDir.appendingPathComponent(name + ".png").path]
  try? p.run()
  p.waitUntilExit()
}
/** A real click, at a place in the window counted from its top left. */
@MainActor func press(_ w: NSWindow, _ x: Double, _ y: Double) async {
  let at = NSPoint(x: x, y: w.contentView!.bounds.height - y)
  for k in [NSEvent.EventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    if let e = NSEvent.mouseEvent(with: k, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { w.sendEvent(e) }
    await pause(0.08)
  }
}
@MainActor func key(_ w: NSWindow, _ chars: String, _ code: UInt16) async {
  for k in [NSEvent.EventType.keyDown, .keyUp] {
    if let e = NSEvent.keyEvent(with: k, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber, context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false, keyCode: code) { w.sendEvent(e) }
    await pause(0.05)
  }
}
func text(_ o: Any?) -> String {
  guard let o else { return "nothing" }
  if let d = try? JSONSerialization.data(withJSONObject: o, options: [.fragmentsAllowed, .sortedKeys]), let s = String(data: d, encoding: .utf8) { return s }
  return "\(o)"
}

/** The app's page over the tab: see-through, and it only takes what lands on its own parts. */
final class Over: NSView {
  var mine: [NSRect] = []
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let p = convert(point, from: superview)
    return mine.contains { $0.contains(p) } ? super.hitTest(point) : nil
  }
}

@MainActor final class Trials {
  let c: [String: Any]
  let site: String
  let pages: URL
  init(_ c: [String: Any]) {
    self.c = c
    site = c["site"] as! String
    pages = URL(fileURLWithPath: c["dist"] as! String)
  }
  let main = Host(id: UUID(uuidString: "0A0A0A0A-0000-4000-8000-000000000001")!)
  let PASS = "aaaa1111-0000-4000-8000-00000000000a"
  let BLOCK = "bbbb2222-0000-4000-8000-00000000000b"

  func run(_ part: String) async {
    note("macOS", nil, ProcessInfo.processInfo.operatingSystemVersionString + ", " + Host.agent)
    switch part {
    case "passwords": await passwords()
    case "again": await again()
    case "shield": await shield("uBOL")
    case "shield-chromium": await shield("uBOL-chromium")
    case "rest": await rest()
    default: note(part, false, "no such part")
    }
    writeJSON(results, "results-\(part).json")
    exit(0)
  }

  func own(_ h: Host, _ x: WKWebExtensionContext, _ page: String) async -> Tab {
    let t = Tab(h.view(x.webViewConfiguration))
    (h.windows.first ?? h.window()).add(t)
    await go(t.view, x.baseURL.absoluteString + page)
    return t
  }

  func passwords() async {
    let w = main.window()
    let tab = Tab(main.view())
    w.add(tab)
    await go(tab.view, site + "/ext/login.html")
    let x: WKWebExtensionContext
    do { x = try await main.add(pages.appendingPathComponent("passwords"), id: "passwords", base: PASS) } catch { return note("the Passwords extension loads", false, error) }
    note("the Passwords extension loads", true, "without access to: \(x.unsupportedAPIs ?? [])")
    let bg = await own(main, x, "trial.html")
    note("what an extension is given here", nil, text(await js(bg.view, "const b = globalThis.browser ?? chrome; return Object.keys(b).sort().join(' ')")))
    let on = await js(bg.view, "return await connect(c)", ["c": c["vault"]!])
    let state = (on as? [String: Any])?["state"] as? [String: Any]
    note("it connects to the vault and opens it", state?["unlocked"] as? Bool == true, text(on))
    for e in x.errors { note("Passwords: an error", nil, e.localizedDescription) }
    note("its scripts for pages are registered", nil, text(await js(bg.view, "return (await (globalThis.browser ?? chrome).scripting.getRegisteredContentScripts()).map(s => s.id + ' ' + s.world)")))

    // Filling.
    w.show(tab)
    await go(tab.view, site + "/ext/login.html")
    let find = "const t = (await (globalThis.browser ?? chrome).tabs.query({})).find(t => t.url?.includes(part)); if (!t) return { none: await (globalThis.browser ?? chrome).tabs.query({}) };"
    let m = await js(bg.view, find + "return { id: t.id, found: await ask({ t: 'matches', tabId: t.id, url: t.url }) }", ["part": "/login.html"])
    note("it knows which login fits the page", text(m).contains("Acme"), text(m))
    let f = await js(bg.view, find + "const m = await ask({ t: 'matches', tabId: t.id, url: t.url }); const all = Array.isArray(m) ? m : (m.matches ?? m.items ?? m.rows ?? []); const id = (all[0] ?? (await ask({ t: 'list' }))[0]).id; return await ask({ t: 'fill', tabId: t.id, itemId: id })", ["part": "/login.html"])
    let got = await js(tab.view, "return window.__state()") as? [String: Any]
    note("it fills a login", got?["user"] as? String == "ana@example.com" && got?["pass"] as? String == "made-up-Pass-77", "\(text(f)) → \(text(got))")
    await shot(tab.view, "filled")

    // The mark in the box and its menu, by hand.
    await go(tab.view, site + "/ext/login.html")
    w.ns.makeKeyAndOrderFront(nil)
    NSApp.activate()
    await pause(1)
    let spot = await js(tab.view, "const r = document.getElementById('user').getBoundingClientRect(); return [r.left + 30, r.top + r.height / 2]") as? [Double] ?? [0, 0]
    await press(w.ns, spot[0], spot[1])
    note("a click lands in the page", text(await js(tab.view, "return document.activeElement?.id ?? ''")).contains("user"))
    w.ns.makeFirstResponder(tab.view)
    await key(w.ns, "\u{F701}", 125)
    await pause(2)
    let menu = await js(tab.view, "return [...document.documentElement.children].map(e => e.tagName + (e.shadowRoot ? '#' : '')).join(' ') + ' | eyes: ' + ('isVisible' in IntersectionObserverEntry.prototype)")
    note("its menu in the page", nil, text(menu))
    await shot(tab.view, "menu")
    screen("menu-screen")

    // The panel behind the button.
    x.performAction(for: tab)
    let shown = await until(8) { self.main.popup?.popupWebView?.url != nil }
    if shown, let p = main.popup?.popupWebView {
      await pause(2)
      let t = text(await js(p, "return document.body.innerText"))
      note("its panel opens", t.contains("Acme"), t)
      await shot(p, "panel")
      main.popup?.closePopup()
    } else { note("its panel opens", false, "nothing was shown") }

    // Its vault page.
    let v = await own(main, x, "vault.html")
    await pause(3)
    note("its vault page opens", nil, text(await js(v.view, "return document.body.innerText.slice(0, 300)")))
    await shot(v.view, "vault")
    w.drop(v)
    w.show(tab)

    await passkey(w, tab, x, site + "/ext/webauthn.html", "localhost", "passkey-local")
    await passkey(w, tab, x, "https://example.com/", "example.com", "passkey-web")
    for e in x.errors { note("Passwords: an error at the end", nil, e.localizedDescription) }
    note("what it asked the browser to open", nil, main.openedByExtension)
  }

  let MAKE = """
  const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const un = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  """
  func passkey(_ w: Win, _ tab: Tab, _ x: WKWebExtensionContext, _ url: String, _ rp: String, _ name: String) async {
    w.show(tab)
    await go(tab.view, url)
    note("\(name): what the page has", nil, text(await js(tab.view, "return { secure: isSecureContext, api: typeof PublicKeyCredential, credentials: typeof navigator.credentials, wrapped: !/native code/.test(String(navigator.credentials?.create)) }")))
    let rows: [(String, String)] = [
      ("made", MAKE + "window.__r = null; navigator.credentials.create({ publicKey: { rp: { name: 'Trial', id: rp }, user: { id: un('dXNlci0x'), name: 'ana@example.com', displayName: 'Ana' }, challenge: un(challenge), pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, attestation: 'none' } }).then(c => window.__r = { id: c.id, rawId: b64(c.rawId), type: c.type, real: c instanceof PublicKeyCredential, clientExtensionResults: c.getClientExtensionResults(), response: { clientDataJSON: b64(c.response.clientDataJSON), attestationObject: b64(c.response.attestationObject) } }, e => window.__r = { error: e.name + ': ' + e.message }); return true"),
      ("used", MAKE + "window.__r = null; navigator.credentials.get({ publicKey: { rpId: rp, challenge: un(challenge), userVerification: 'required' } }).then(c => window.__r = { id: c.id, rawId: b64(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults(), response: { clientDataJSON: b64(c.response.clientDataJSON), authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature), userHandle: c.response.userHandle ? b64(c.response.userHandle) : undefined } }, e => window.__r = { error: e.name + ': ' + e.message }); return true"),
    ]
    var kept: [String: Any] = ["rp": rp, "origin": url.hasPrefix("https") ? "https://example.com" : site]
    for (what, script) in rows {
      let before = main.windows.count
      let started = await js(tab.view, script, ["rp": rp, "challenge": c["challenge"]!])
      guard started as? Bool == true else { note("\(name): \(what)", false, text(started)); return }
      guard await until(12, { self.main.windows.count > before }), let ask = main.windows.last?.front?.view else {
        note("\(name): \(what)", false, "no question came: " + text(await js(tab.view, "return window.__r")))
        return
      }
      _ = await until(8) { text(await js(ask, "return !!document.getElementById('pin')")) == "1" || text(await js(ask, "return !!document.getElementById('pin')")) == "true" }
      await shot(ask, "\(name)-\(what)")
      _ = await js(ask, "for (const id of ['pin', 'pin-again']) { const e = document.getElementById(id); if (e) e.value = '482913'; } document.getElementById('pin-form').requestSubmit();")
      _ = await until(15) { !(await js(tab.view, "return window.__r") is NSNull) && (await js(tab.view, "return window.__r")) != nil }
      let r = await js(tab.view, "return window.__r")
      kept[what] = r
      let d = r as? [String: Any]
      note("\(name): \(what)", d != nil && d?["error"] == nil, text(r))
      if d?["error"] != nil { return }
      await pause(0.5)
    }
    writeJSON(kept, "\(name).json")
  }

  /** The app closed and opened again: is the extension's vault still there? */
  func again() async {
    main.window()
    do {
      let x = try await main.add(pages.appendingPathComponent("passwords"), id: "passwords", base: PASS)
      let bg = await own(main, x, "trial.html")
      let s = await js(bg.view, "return await ask({ t: 'state' })") as? [String: Any]
      note("after a restart it is still connected, and locked", s?["connected"] as? Bool == true && s?["unlocked"] as? Bool == false, text(s))
      let u = await js(bg.view, "await ask({ t: 'unlock', password: p }); return await ask({ t: 'state' })", ["p": (c["vault"] as! [String: Any])["master"]!]) as? [String: Any]
      note("and opens with the vault password", u?["unlocked"] as? Bool == true, text(u))
      // Another profile has nothing of it.
      let other = Host(id: UUID(uuidString: "0B0B0B0B-0000-4000-8000-000000000002")!)
      other.window()
      let y = try await other.add(pages.appendingPathComponent("passwords"), id: "passwords", base: PASS)
      let b2 = await own(other, y, "trial.html")
      let t = await js(b2.view, "return await ask({ t: 'state' })") as? [String: Any]
      note("another profile's copy knows nothing of it", t?["connected"] as? Bool == false, text(t))
    } catch { note("starting again", false, error) }
  }

  func shield(_ folder: String) async {
    let w = main.window()
    let tab = Tab(main.view())
    w.add(tab)
    await go(tab.view, site + "/ads")
    let bare = await js(tab.view, "return await look()") as? [String: Any]
    note("\(folder): without it", bare?["googlesyndication"] as? String == "loaded", text(bare))
    let t0 = Date()
    let x: WKWebExtensionContext
    do { x = try await main.add(pages.appendingPathComponent(folder), id: folder, base: BLOCK) } catch { return note("\(folder) loads", false, error) }
    note("\(folder) loads", true, String(format: "%.1f s", Date().timeIntervalSince(t0)))
    var last: Any?
    let stopped = await until(100) {
      await go(tab.view, self.site + "/ads")
      last = await js(tab.view, "return await look()")
      return (last as? [String: Any])?["googlesyndication"] as? String == "stopped"
    }
    note("\(folder) stops adverts", stopped, String(format: "after %.1f s: ", Date().timeIntervalSince(t0)) + text(last))
    let d = last as? [String: Any]
    note("\(folder) lets ordinary scripts be", d?["ordinary"] as? String == "loaded")
    await pause(2)
    let hidden = await until(15) { text(await js(tab.view, "return getComputedStyle(document.getElementById('box')).display")).contains("none") }
    note("\(folder) hides the advert's empty box", hidden)
    await shot(tab.view, folder + "-page")
    let p = await own(main, x, "dashboard.html")
    await pause(3)
    note("\(folder): its settings page", nil, text(await js(p.view, "return document.body.innerText.slice(0, 400)")))
    await shot(p.view, folder + "-settings")
    let set = await js(p.view, """
      const a = globalThis.browser ?? chrome, ask = (m) => a.runtime.sendMessage(m);
      const had = await ask({ what: 'getFilteringModeDetails' });
      await ask({ what: 'setFilteringModeDetails', modes: { none: ['localhost'], basic: [], optimal: ['all-urls'], complete: [] } });
      return { had, now: await ask({ what: 'getFilteringModeDetails' }), lists: await ask({ what: 'getEnabledRulesets' }) };
    """)
    note("\(folder): switching it off for one site, as our own settings do", nil, text(set))
    w.show(tab)
    let off = await until(20) {
      await go(tab.view, self.site + "/ads")
      return (await js(tab.view, "return await look()") as? [String: Any])?["googlesyndication"] as? String == "loaded"
    }
    note("\(folder) leaves that site alone", off)
    for e in x.errors.prefix(6) { note("\(folder): an error", nil, e.localizedDescription) }
  }

  func rest() async {
    let w = main.window()
    let tab = Tab(main.view())
    w.add(tab)
    await go(tab.view, site + "/plain")

    // The app's page on top.
    let over = Over(frame: w.ns.contentView!.bounds)
    over.autoresizingMask = [.width, .height]
    let c = WKWebViewConfiguration()
    c.websiteDataStore = .nonPersistent()
    let app = WKWebView(frame: over.bounds, configuration: c)
    app.setValue(false, forKey: "drawsBackground")
    over.addSubview(app)
    over.mine = [NSRect(x: 0, y: 0, width: 1000, height: 60), NSRect(x: 620, y: 60, width: 300, height: 320)]
    w.ns.contentView!.addSubview(over, positioned: .above, relativeTo: tab.view)
    app.loadHTMLString("<style>body{margin:0;font:15px system-ui;background:transparent}#bar{position:fixed;inset:0 0 auto 0;height:60px;background:#f4efe8;line-height:60px;padding-left:20px}#menu{position:fixed;left:620px;top:60px;width:280px;height:300px;margin:10px;border-radius:14px;background:#fffc;box-shadow:0 10px 40px #0004;backdrop-filter:blur(12px)}</style><div id=bar>The app's own bar</div><div id=menu><button id=b style='margin:20px;width:160px;height:50px'>A menu row</button></div><script>window.pressed=0;b.onclick=()=>window.pressed++</script>", baseURL: nil)
    await pause(2)
    NSApp.activate()
    w.ns.makeKeyAndOrderFront(nil)
    await pause(0.5)
    screen("over")
    await press(w.ns, 300, 330)
    await press(w.ns, 710, 115)
    let under = text(await js(tab.view, "return window.pressed")), top = text(await js(app, "return window.pressed"))
    note("the app's page lies see-through on the tab; a click beside its parts reaches the site, one on a menu doesn't", under == "1" && top == "1", "site \(under), menu \(top)")
    over.removeFromSuperview()

    // For the side chat.
    await shot(tab.view, "picture")
    let world = WKContentWorld.world(name: "promptly-agent")
    if let driver = self.c["agent"] as? String {
      let r = await js(tab.view, driver + "\n; return { has: typeof globalThis.pp, said: JSON.stringify(globalThis.pp.read({})).slice(0, 400) }", world: world)
      note("the side chat's own script reads the page", text(r).contains("marmalade"), text(r))
      note("and the page can't see it", text(await js(tab.view, "return typeof globalThis.pp")).contains("undefined"))
      let click = await js(tab.view, "const e = globalThis.pp; const said = JSON.stringify(e.read({})); const n = Number(/\\[(\\d+)\\][^\\n]*Press me/.exec(said)?.[1] ?? /(\\d+)[^\\d]{0,12}Press me/.exec(said)?.[1]); return { n, r: await e.click(n) }", world: world)
      note("and presses a button on it", text(await js(tab.view, "return window.pressed")) == "2", text(click))
    }
    if let pdf = try? await tab.view.pdf() { note("the page as a PDF", pdf.count > 1000, "\(pdf.count) bytes") } else { note("the page as a PDF", false) }
    if let f = try? await tab.view.find("marmalade") { note("finding words on the page", f.matchFound) } else { note("finding words on the page", false) }
    tab.view.pageZoom = 1.5
    await pause(0.5)
    note("zoom", text(await js(tab.view, "return innerWidth")) != "1000", text(await js(tab.view, "return innerWidth")))
    tab.view.pageZoom = 1

    // Profiles, and a private window.
    let two = Host(id: UUID(uuidString: "0B0B0B0B-0000-4000-8000-000000000002")!), hidden = Host(id: nil)
    let put = "document.cookie = 'who=' + me + ';max-age=9999'; localStorage.who = me; return document.cookie + ' ' + localStorage.who"
    let look = "return document.cookie + ' ' + (localStorage.who ?? '-')"
    _ = await js(tab.view, put, ["me": "first"])
    for (n, h) in [("another profile", two), ("a private window", hidden)] {
      let t = Tab(h.view())
      h.window().add(t)
      await go(t.view, site + "/plain")
      let saw = text(await js(t.view, look))
      note("\(n) has its own cookies", !saw.contains("first"), saw)
      _ = await js(t.view, put, ["me": n])
    }
    await go(tab.view, site + "/plain")
    note("and the first kept its own", text(await js(tab.view, look)).contains("who=first first"))

    // Apple's own lists for blocking, should uBlock Origin Lite not do.
    let rule = #"[{"trigger":{"url-filter":".*","if-domain":["*localhost"],"resource-type":["script"],"load-type":["third-party"]},"action":{"type":"block"}},{"trigger":{"url-filter":".*"},"action":{"type":"css-display-none","selector":".adsbygoogle"}}]"#
    if let l = try? await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "t", encodedContentRuleList: rule) {
      let s = main.setting()
      s.userContentController.add(l)
      let t = Tab(main.view(s))
      w.add(t)
      await go(t.view, site + "/ads")
      let r = await js(t.view, "return await look()") as? [String: Any]
      note("Apple's own blocking lists work", r?["googlesyndication"] as? String == "stopped" && r?["box"] as? String == "none", text(r))
    } else { note("Apple's own blocking lists work", false) }

    // What sites are told, and Google's sign-in page as far as it goes without an account.
    note("what the browser calls itself", nil, text(await js(tab.view, "return navigator.userAgent")))
    await go(tab.view, "https://accounts.google.com/")
    await pause(2)
    let g = text(await js(tab.view, "return location.host + ' | ' + document.title + ' | ' + document.body.innerText.slice(0, 200)"))
    note("Google's sign-in page opens (no account was used)", g.contains("accounts.google.com"), g)
    await shot(tab.view, "google")
  }
}

/** For a person: a window with an address, back and forward, and the ad blocker. */
@MainActor final class Browse: NSObject, NSApplicationDelegate, NSTextFieldDelegate, NSWindowDelegate {
  let host = Host(id: UUID(uuidString: "0C0C0C0C-0000-4000-8000-000000000003")!)
  let address = NSTextField(), said = NSTextField(labelWithString: "")
  var tab: Tab!
  var watch: NSKeyValueObservation?
  func start() {
    let w = host.window(size: NSSize(width: 1180, height: 800))
    w.ns.title = "Promptly browser trial"
    w.ns.delegate = self
    w.ns.center()
    tab = Tab(host.view())
    w.add(tab)
    let bar = NSStackView(views: [button("‹", #selector(back)), button("›", #selector(ahead)), button("↻", #selector(again)), address, button("Google sign-in", #selector(google)), said])
    bar.edgeInsets = NSEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)
    address.placeholderString = "Type an address and press Return"
    address.target = self
    address.action = #selector(typed)
    address.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let box = NSTitlebarAccessoryViewController()
    bar.frame = NSRect(x: 0, y: 0, width: 1180, height: 40)
    box.view = bar
    box.layoutAttribute = .bottom
    w.ns.addTitlebarAccessoryViewController(box)
    watch = tab.view.observe(\.url) { [weak self] v, _ in MainActor.assumeIsolated { self?.address.stringValue = v.url?.absoluteString ?? "" } }
    google()
    said.stringValue = "Ad blocker: starting"
    Task {
      do {
        _ = try await host.add(Bundle.main.resourceURL!.appendingPathComponent("uBOL"), id: "uBOL", base: "bbbb2222-0000-4000-8000-00000000000b")
        said.stringValue = "Ad blocker: on"
      } catch { said.stringValue = "Ad blocker: didn't start" }
    }
  }
  func button(_ t: String, _ a: Selector) -> NSButton { NSButton(title: t, target: self, action: a) }
  @objc func back() { tab.view.goBack() }
  @objc func ahead() { tab.view.goForward() }
  @objc func again() { tab.view.reload() }
  @objc func google() { tab.view.load(URLRequest(url: URL(string: "https://accounts.google.com/")!)) }
  @objc func typed() {
    let s = address.stringValue.trimmingCharacters(in: .whitespaces)
    let u = s.contains("://") ? s : s.contains(".") && !s.contains(" ") ? "https://" + s : "https://duckduckgo.com/?q=" + (s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
    if let url = URL(string: u) { tab.view.load(URLRequest(url: url)) }
  }
  func windowWillClose(_ n: Notification) { NSApp.terminate(nil) }
}

@MainActor func menus() {
  let bar = NSMenu()
  let app = NSMenuItem(), edit = NSMenuItem()
  app.submenu = NSMenu()
  app.submenu!.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
  edit.submenu = NSMenu(title: "Edit")
  for (t, s, k) in [("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] { edit.submenu!.addItem(withTitle: t, action: Selector((s)), keyEquivalent: k) }
  bar.addItem(app)
  bar.addItem(edit)
  NSApp.mainMenu = bar
}

MainActor.assumeIsolated {
  let app = NSApplication.shared
  app.setActivationPolicy(.regular)
  menus()
  if let file = env["TRIAL"], let d = FileManager.default.contents(atPath: file), let c = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
    let t = Trials(c)
    Task { @MainActor in await t.run(env["TRIAL_PART"] ?? "rest") }
    app.run()
  } else {
    let b = Browse()
    b.start()
    app.activate()
    withExtendedLifetime(b) { app.run() }
  }
}
