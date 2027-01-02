// Runs in the page itself on a Mac, before anything of its own: what a page does when a media key
// is pressed is only known to those who were there as it said so. The app asks it for what the
// strip of what plays can do (`web/playing.rs`).
(() => {
  const all = globalThis.MediaSession?.prototype;
  const set = all?.setActionHandler;
  if (!set || globalThis.promptlyKeys) return;
  const had = new Map();
  const with_it = {
    setActionHandler(action, does) {
      const r = set.call(this, action, does);
      does ? had.set(action, does) : had.delete(action);
      return r;
    },
  };
  Object.defineProperty(all, "setActionHandler", { value: with_it.setActionHandler, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(globalThis, "promptlyKeys", {
    value: (press) => {
      if (!had.size) return null;
      let what = press;
      if (press === "turn") {
        const on = navigator.mediaSession.playbackState;
        const sounds = on === "none" ? [...document.querySelectorAll("video,audio")].some((e) => !e.paused && !e.ended) : on === "playing";
        what = sounds ? "pause" : "play";
      }
      if (what && !had.has(what)) return null;
      if (what) had.get(what)({ action: what });
      return had.has("nexttrack");
    },
  });
})();
