/**
 * The secret an invite link (or a computer's "carry on with your phone" code,
 * or a link back in for who forgot their password) carries: `/join#<secret>`.
 *
 * It sits after the "#", which browsers never send to a server. This takes it
 * out of the address straight away, so it isn't in the history, a screenshot
 * or a page opened next, and keeps it for this tab only: a phone often drops
 * a page while someone looks something up, and they'd otherwise lose their
 * place. It's forgotten once it has been used or turned out not to work.
 */
export type Ticket = { kind: "invite" | "phone" | "back"; secret: string };

const KEY = "promptly.join";

export function parseTicket(hash: string): Ticket | null {
  const raw = hash.replace(/^#/, "").trim();
  const phone = /^phone\.([0-9a-f]{16,64})$/.exec(raw);
  if (phone) return { kind: "phone", secret: phone[1] };
  const back = /^back\.([a-z0-9]{16,64})$/i.exec(raw);
  if (back) return { kind: "back", secret: back[1].toLowerCase() };
  return /^[a-z0-9]{16,64}$/i.test(raw) ? { kind: "invite", secret: raw.toLowerCase() } : null;
}

export function takeTicket(): Ticket | null {
  const fresh = parseTicket(window.location.hash);
  if (window.location.hash) {
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }
  try {
    if (fresh) sessionStorage.setItem(KEY, JSON.stringify(fresh));
    const kept = sessionStorage.getItem(KEY);
    return fresh ?? (kept ? (JSON.parse(kept) as Ticket) : null);
  } catch {
    return fresh;
  }
}

export function forgetTicket(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing was kept */
  }
}
