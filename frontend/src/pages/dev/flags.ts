/** Developer pages: on in a dev build, or in a browser where localStorage
 *  "promptly.dev" names one:
 *
 *    localStorage.setItem("promptly.dev", "voice")   /dev/voice, the voice engine (the e2e suite uses it)
 *    localStorage.setItem("promptly.dev", "parts")   /dev/parts, every shared part in every state
 */
function on(page: string): boolean {
  if (import.meta.env.DEV) return true;
  try {
    return window.localStorage.getItem("promptly.dev") === page;
  } catch {
    return false;
  }
}

export const voiceHarnessEnabled = () => on("voice");
export const partsPageEnabled = () => on("parts");
