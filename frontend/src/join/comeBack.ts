/**
 * Making the vault happens on the Passwords page, which is a page of its own
 * (``/passwords/``). This is how it knows to send someone who came from there
 * because Today offered it back afterwards. Imports nothing: that
 * page takes in none of the main app.
 */
const KEY = "promptly.joining";

export function rememberJoining(): void {
  try {
    sessionStorage.setItem(KEY, "1");
  } catch {
    /* they find their way back from Today */
  }
}

/** Where to go once the vault is made, or null to stay. Asked once. */
export function backToJoining(): string | null {
  try {
    const on = sessionStorage.getItem(KEY) === "1";
    sessionStorage.removeItem(KEY);
    return on ? "/welcome?for=passwords" : null;
  } catch {
    return null;
  }
}
