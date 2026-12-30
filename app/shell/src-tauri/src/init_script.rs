//! The script that runs in the window before any of the page's own: it tells the page where
//! the engine is (`window.__PP_ENGINE__`) and gives it the shell's few calls
//! (`window.__PP_SHELL__`, declared in `app/shell/pp-shell.d.ts`).
//!
//! It does nothing on a page that is not on one of the app's own origins, so the engine's
//! token is never handed to anything else even if a navigation slipped through.

/// The name of the DOM event sent to the page when a notification with a thread is clicked.
pub const OPEN_THREAD_EVENT: &str = "pp-shell:open-thread";

/// The script, with the engine's address and the app's own origins written in as JSON.
pub fn script(engine_url: &str, own_origins: &[String]) -> String {
    let url = serde_json::to_string(engine_url).unwrap_or_else(|_| "\"\"".into());
    let own = serde_json::to_string(own_origins).unwrap_or_else(|_| "[]".into());
    TEMPLATE.replace("__OWN__", &own).replace("__URL__", &url)
}

/// The script for the app's page in a window of one side only (`apart`).
pub fn only(engine_url: &str, own_origins: &[String], side: &str) -> String {
    let own = serde_json::to_string(own_origins).unwrap_or_else(|_| "[]".into());
    let side = serde_json::to_string(side).unwrap_or_else(|_| "\"\"".into());
    format!(
        "if ({own}.indexOf(window.location.origin) >= 0) Object.defineProperty(window, \"__PP_ONLY__\", {{ value: {side}, enumerable: true }});\n{}",
        script(engine_url, own_origins)
    )
}

/// The script for the page of a private window: only the browser's own calls, and no engine.
#[cfg(all(windows, feature = "browser"))]
pub fn private(own_origins: &[String]) -> String {
    let own = serde_json::to_string(own_origins).unwrap_or_else(|_| "[]".into());
    PRIVATE.replace("__OWN__", &own)
}

#[cfg(all(windows, feature = "browser"))]
const PRIVATE: &str = r#"(function () {
  "use strict";
  var own = __OWN__;
  if (own.indexOf(window.location.origin) < 0) return;
  var shell = Object.freeze({
    web: function (op, args) {
      var tauri = window.__TAURI_INTERNALS__;
      if (!tauri || typeof tauri.invoke !== "function") return Promise.reject(new Error("The desktop app is not available."));
      return tauri.invoke("shell_web", { op: String(op), args: args || null });
    }
  });
  Object.defineProperty(window, "__PP_PRIVATE__", { value: true, enumerable: true });
  Object.defineProperty(window, "__PP_SHELL__", { value: shell, enumerable: true });
})();
"#;

/// For the strip over a page that is booked at (`web/booking/window.rs`): it can ask for what its
/// own buttons do, and for nothing else.
#[cfg(all(windows, feature = "browser"))]
pub fn booking(own_origins: &[String]) -> String {
    let own = serde_json::to_string(own_origins).unwrap_or_else(|_| "[]".into());
    BOOKING.replace("__OWN__", &own)
}

#[cfg(all(windows, feature = "browser"))]
const BOOKING: &str = r#"(function () {
  "use strict";
  var own = __OWN__;
  if (own.indexOf(window.location.origin) < 0) return;
  var strip = Object.freeze({
    ask: function (op, args) {
      var tauri = window.__TAURI_INTERNALS__;
      if (!tauri || typeof tauri.invoke !== "function") return Promise.reject(new Error("The desktop app is not available."));
      return tauri.invoke("shell_booking", { op: String(op), args: args || null });
    }
  });
  Object.defineProperty(window, "__PP_BOOKING__", { value: strip, enumerable: true });
})();
"#;

/// Script that hands the strip what it shows (already JSON).
#[cfg(all(windows, feature = "browser"))]
pub fn booking_is(state: &str) -> String {
    format!("window.dispatchEvent(new CustomEvent(\"pp-shell:booking\", {{ detail: {state} }}));")
}

/// The name of the DOM event that tells the page where the Promptly side stands.
pub const PROMPTLY_EVENT: &str = "pp-shell:promptly";

/// Script that hands the page the Promptly side's state (already JSON).
pub fn promptly(state: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent({event}, {{ detail: {state} }}));",
        event = serde_json::to_string(PROMPTLY_EVENT).unwrap_or_default(),
    )
}

/// The name of the DOM event that tells the page which other computers there are.
pub const THERE_EVENT: &str = "pp-shell:there";

/// Script that hands the page those (already JSON).
pub fn there(places: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent({event}, {{ detail: {places} }}));",
        event = serde_json::to_string(THERE_EVENT).unwrap_or_default(),
    )
}

/// The name of the DOM event that tells the page where new versions of the app stand.
pub const UPDATE_EVENT: &str = "pp-shell:update";

/// Script that hands the page that state (already JSON).
pub fn update(state: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent({event}, {{ detail: {state} }}));",
        event = serde_json::to_string(UPDATE_EVENT).unwrap_or_default(),
    )
}

/// The name of the DOM event that has the page show a part of the app's settings.
pub const SETTINGS_EVENT: &str = "pp-shell:settings";

/// Script for that. `place` is one of the names of `promptly::bridge::Place`.
pub fn settings(place: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent({event}, {{ detail: {place} }}));",
        event = serde_json::to_string(SETTINGS_EVENT).unwrap_or_default(),
        place = serde_json::to_string(place).unwrap_or_else(|_| "\"\"".into()),
    )
}

/// Script that tells the page a notification about `thread_id` was clicked. The id has been
/// checked by `checks::thread_id` and is written in as a JSON string either way.
pub fn open_thread(thread_id: &str) -> String {
    let id = serde_json::to_string(thread_id).unwrap_or_else(|_| "\"\"".into());
    format!(
        "window.dispatchEvent(new CustomEvent({event}, {{ detail: {{ threadId: {id} }} }}));",
        event = serde_json::to_string(OPEN_THREAD_EVENT).unwrap_or_default(),
    )
}

const TEMPLATE: &str = r#"(function () {
  "use strict";
  var own = __OWN__;
  if (own.indexOf(window.location.origin) < 0) return;
  function call(command, args) {
    var tauri = window.__TAURI_INTERNALS__;
    if (!tauri || typeof tauri.invoke !== "function") {
      return Promise.reject(new Error("The desktop app is not available."));
    }
    return tauri.invoke(command, args || {});
  }
  // What the shell sends on by itself, in its order: longer things take a slower way.
  function channel(on) {
    var tauri = window.__TAURI_INTERNALS__;
    var next = 0, held = {}, end = -1;
    var id = tauri.transformCallback(function (raw) {
      if (!raw || typeof raw !== "object") return;
      if (raw.end) end = raw.index;
      else held[raw.index] = raw.message;
      while (next in held) {
        var message = held[next];
        delete held[next++];
        on(message);
      }
      if (next === end) tauri.unregisterCallback(id);
    });
    return "__CHANNEL__:" + id;
  }
  var engine = Object.freeze({ url: __URL__ });
  var shell = Object.freeze({
    pickFolder: function () { return call("shell_pick_folder"); },
    pickFile: function () { return call("shell_pick_file"); },
    notify: function (title, body, threadId) {
      return call("shell_notify", {
        title: String(title == null ? "" : title),
        body: String(body == null ? "" : body),
        threadId: threadId == null ? null : String(threadId)
      });
    },
    openExternal: function (url) { return call("shell_open_external", { url: String(url) }); },
    setBadge: function (count) { return call("shell_set_badge", { count: Math.max(0, Math.min(1000000, Math.trunc(Number(count)) || 0)) }); },
    info: function () { return call("shell_info"); },
    setOpenAtLogin: function (on) { return call("shell_set_open_at_login", { on: !!on }); },
    getOpenAtLogin: function () { return call("shell_get_open_at_login"); },
    quit: function () { return call("shell_quit"); },
    report: function (what) { return call("shell_report", { what: String(what).slice(0, 4000) }); },
    web: function (op, args) {
      return call("shell_web", { op: String(op), args: args || null });
    },
    update: Object.freeze({
      state: function () { return call("shell_update_state"); },
      look: function () { return call("shell_update_look"); },
      install: function () { return call("shell_update_install"); },
      setAuto: function (on) { return call("shell_update_auto", { on: !!on }); }
    }),
    size: function (side, up) { return call("shell_size", { side: String(side), up: typeof up === "boolean" ? up : null }); },
    apart: function (side) { return call("shell_apart", { side: String(side) }); },
    capture: function (x, y, width, height, scale) {
      return call("shell_capture", { x: Number(x), y: Number(y), width: Number(width), height: Number(height), scale: Number(scale) || 1 });
    },
    browser: Object.freeze({
      open: function (url) { return call("shell_browser_open", { url: String(url) }); },
      drive: function (op, args) {
        var a = args || {};
        return call("shell_browser_drive", {
          op: String(op),
          target: a.target == null ? null : String(a.target),
          text: a.text == null ? null : String(a.text),
          submit: !!a.submit
        });
      },
      state: function () { return call("shell_browser_state"); },
      show: function () { return call("shell_browser_show"); }
    }),
    promptly: Object.freeze({
      state: function () { return call("shell_promptly_state"); },
      show: function (on) { return call("shell_promptly_show", { on: !!on }); },
      connect: function (address) { return call("shell_promptly_connect", { address: String(address) }); },
      disconnect: function () { return call("shell_promptly_disconnect"); },
      home: function () { return call("shell_promptly_home"); },
      reload: function () { return call("shell_promptly_reload"); },
      lend: function () { return call("shell_promptly_lend"); },
      lendEnd: function () { return call("shell_promptly_lend_end"); },
      lendAgent: function (agent, on) { return call("shell_promptly_lend_agent", { agent: String(agent), on: !!on }); },
      booking: function (op, args) { return call("shell_booking", { op: String(op), args: args || null }); },
      useProjects: function (on) { return call("shell_promptly_use_projects", { on: !!on }); },
      projects: function (on) { return call("shell_promptly_projects", { on: !!on }); },
      answerDevice: function (id, yes) { return call("shell_promptly_device", { id: String(id), yes: yes === true }); },
      removeDevice: function (id) { return call("shell_promptly_device_remove", { id: String(id) }); },
      there: function (op, args) { return call("shell_there", { op: String(op), args: args || {} }); },
      openThere: function (computer, ask, on) {
        if (!window.__TAURI_INTERNALS__) return call("shell_there_open");
        return call("shell_there_open", { computer: String(computer), ask: ask === true, to: channel(on) });
      }
    })
  });
  Object.defineProperty(window, "__PP_ENGINE__", { value: engine, enumerable: true });
  Object.defineProperty(window, "__PP_SHELL__", { value: shell, enumerable: true });
})();
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_address_and_origins_as_json() {
        let s = script(
            "ws://127.0.0.1:4321/ws?token=abc",
            &["http://tauri.localhost".into()],
        );
        assert!(s.contains(r#"var own = ["http://tauri.localhost"];"#));
        assert!(s.contains(r#"url: "ws://127.0.0.1:4321/ws?token=abc""#));
        assert!(!s.contains("__URL__") && !s.contains("__OWN__"));
    }

    #[cfg(all(windows, feature = "browser"))]
    #[test]
    fn a_private_window_is_told_of_no_engine() {
        let s = private(&["http://tauri.localhost".into()]);
        assert!(s.contains(r#"var own = ["http://tauri.localhost"];"#));
        assert!(!s.contains("__PP_ENGINE__") && !s.contains("__OWN__"));
        // One call, and the shell says which of what is asked by it a private window may have.
        assert_eq!(s.matches("invoke(\"").count(), 1);
    }

    #[test]
    fn quotes_cannot_break_out() {
        let s = script("\"); alert(1); (\"", &["a\"b".into()]);
        assert!(s.contains(r#"url: "\"); alert(1); (\"""#));
        assert!(s.contains(r#"["a\"b"]"#));
        let e = open_thread("x\"); alert(1); //");
        assert!(e.contains(r#"threadId: "x\"); alert(1); //""#));
        assert!(e.contains(r#"new CustomEvent("pp-shell:open-thread""#));
        assert_eq!(
            settings("browser"),
            r#"window.dispatchEvent(new CustomEvent("pp-shell:settings", { detail: "browser" }));"#
        );
    }
}
