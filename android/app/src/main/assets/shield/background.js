// Carries the app's few questions to uBlock Origin, and the answers back (see Shield.kt).
const port = browser.runtime.connectNative("promptly");
port.onMessage.addListener(async (m) => {
  let answer = "";
  try {
    answer = await browser.shield.run(m.what, m.arg);
  } catch {
    // An empty answer says it didn't work.
  }
  port.postMessage({ id: m.id, answer });
});
