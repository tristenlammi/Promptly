// The words on the app's page, as a screen reader hears them, for `mac-use.sh`.
function run() {
  const app = Application("System Events").processes.whose({ bundleIdentifier: "org.promptly.projects" })[0];
  const words = [];
  const until = Date.now() + 15000;
  const look = (e) => {
    if (Date.now() > until) return;
    try {
      for (const said of [e.value(), e.title(), e.description()]) if (typeof said === "string" && said) words.push(said);
    } catch (_) {}
    try {
      e.uiElements().forEach(look);
    } catch (_) {}
  };
  look(app.windows[0]);
  return words.join("\n");
}
