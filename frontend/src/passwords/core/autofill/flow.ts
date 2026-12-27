// A sign-in that continues across pages (plan 6.3). Per tab: which item was chosen,
// and what's been filled, so step 2 fills with the same item and no second choice.
// Holds an item id and timestamps, never a secret.

/** ``unsent``: filled as the page opened, and nobody has signed in with it yet. */
export type TabFlow = { itemId: string; host: string; filled: string[]; at: number; otpDone?: boolean; unsent?: boolean };
const TTL_MS = 5 * 60 * 1000;

export function flowFor(flow: TabFlow | undefined, host: string, sameSite: (a: string, b: string) => boolean, now = Date.now()): TabFlow | null {
  if (!flow) return null;
  if (now - flow.at > TTL_MS) return null;
  if (flow.host !== host && !sameSite(flow.host, host)) return null;
  return flow;
}

export function advance(flow: TabFlow, roles: string[], now = Date.now()): TabFlow {
  return { ...flow, filled: [...new Set([...flow.filled, ...roles])], at: now };
}

/** The flow after filling on this page: the same item on the same site carries on, and
 *  anything else starts again. Never restores an earlier item. */
export function afterFill(prev: TabFlow | undefined, itemId: string, host: string, roles: string[], sameSite: (a: string, b: string) => boolean, now = Date.now()): TabFlow {
  const live = flowFor(prev, host, sameSite, now);
  if (live && live.itemId === itemId) return { ...advance(live, roles, now), host };
  return { itemId, host, filled: [...new Set(roles)], at: now };
}

/** Plan 6.3: once the password's gone in and the page has moved on, what about the 2FA
 *  code? A page with a code box gets it filled, by the person, from the same item. A
 *  page with no box gets it on the clipboard, once. A password box still on screen means
 *  we're not past that step yet, or the login failed, so nothing happens. */
export function codeStep(flow: TabFlow | null, hasTotp: boolean, page: { hasCodeField: boolean; hasPasswordField: boolean }): "copy" | "wait" | "none" {
  if (!flow || !hasTotp || flow.otpDone || flow.unsent) return "none";
  if (!flow.filled.includes("password")) return "none";
  if (flow.filled.includes("otp") || flow.filled.includes("otp-digit")) return "none";
  if (page.hasCodeField || page.hasPasswordField) return "wait";
  return "copy";
}

/** The steps of signing in that may be filled as a page opens, and which boxes each has.
 *  Never a form where a password is chosen or changed. */
const OPEN_STEPS: Record<string, string[]> = { signin: ["username", "password"], "email-first": ["username"], "password-next": ["password"] };

export const openSteps = (kind: string | undefined): string[] => OPEN_STEPS[kind ?? ""] ?? [];

export type OpenLogin = { id: string; kind: string; optedIn: boolean; reprompt: boolean; downgrade: boolean; username?: string; usedAt?: number; addresses?: number };
export type OpenRules = {
  /** The setting for every login. Off, only a login that asks for it itself is filled. */
  everyLogin: boolean;
  /** Plain http, on these addresses and no others. */
  allowPlainHttp?: (url: URL) => boolean;
  /** The step before, in this tab: the username someone typed, or the login we filled. */
  typedUser?: string;
  flowItem?: string;
};
/** How sure the page has to make us that it's a way in before anything goes in. "asked": the
 *  login itself asks to be filled here. "lone": a password step, and nothing known about the
 *  step before it, so its own button has to say so: a settings page can hold one password box. */
export type OpenCare = "asked" | "page" | "lone";

const sameUser = (a: string | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

/** Plan 6.6 and D153: which login goes in as a page opens, if any. Only the exact host and port,
 *  in the top frame, over https unless the caller allows this address. Anything looser needs a
 *  person. With several it's the one last used here, and before any has been, the one saved for
 *  the fewest addresses: a login for this alone rather than one for a dozen services (D185).
 *  Either way a page has no say in it. */
export function loginToFillOnOpen(page: { url: string; frameId: number; kind?: string }, matches: OpenLogin[], rules: OpenRules): { id: string; care: OpenCare } | null {
  if (page.frameId !== 0 || !openSteps(page.kind).length) return null;
  let url: URL;
  try {
    url = new URL(page.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && rules.allowPlainHttp?.(url))) return null;
  // Without the setting, one login has to be the only one this page could mean.
  if (!rules.everyLogin && (matches.length !== 1 || !matches[0].optedIn)) return null;
  let here = matches.filter((m) => m.kind === "host" || m.kind === "exact");
  let lone = false;
  if (page.kind === "email-first") here = here.filter((m) => m.username);
  const typed = rules.typedUser === undefined ? [] : here.filter((m) => sameUser(m.username, rules.typedUser!));
  if (typed.length) here = typed;
  else if (page.kind === "password-next") {
    // Someone else's username went before this password.
    if (rules.typedUser !== undefined) return null;
    if (rules.flowItem !== undefined) here = here.filter((m) => m.id === rules.flowItem);
    else lone = true;
  }
  const [m] = [...here].sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0) || (a.addresses ?? 1) - (b.addresses ?? 1));
  if (!m || m.reprompt || m.downgrade) return null;
  return { id: m.id, care: lone && m.username ? "lone" : m.optedIn && page.kind === "signin" ? "asked" : "page" };
}

export type NextAction = { fill: string[]; copyOtp: boolean };

/** After a fill, what the user would want next for this kind of form. */
export function nextFor(kind: string, hasOtp: boolean, flow: TabFlow | null): NextAction {
  if (kind === "otp") return { fill: ["otp"], copyOtp: false };
  if (kind === "email-first") return { fill: ["username"], copyOtp: false };
  if (kind === "password-next") return { fill: ["password"], copyOtp: false };
  if (kind === "signin") {
    const done = flow?.filled ?? [];
    const fill = ["username", "password"].filter((r) => !done.includes(r) || r === "password");
    // Most sites go straight to a 2FA page; have the code ready.
    return { fill, copyOtp: hasOtp };
  }
  return { fill: [], copyOtp: false };
}
