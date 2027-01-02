// The inline menu, in an extension iframe the page can't read or restyle. It has titles
// and usernames for this frame, and a mail code when the sender matches the site. It
// ignores window messages entirely: a page can't talk to it, and only a press it judged
// good counts (press.ts). The fragment of its address is its name: the frame that opened
// it holds the same random token, and the background only ever deals with that frame.
import { inlineCanAct, type PressGuard, pressGuard } from "./press";
import { APP_BUILD, type Candidate, type CardAsk, ext } from "./rpc";

const root = document.getElementById("root")!;
const token = location.hash.slice(1);
const guard: PressGuard = pressGuard(root);

const call = async (m: Record<string, unknown>) => {
  const r = (await ext.runtime.sendMessage({ ...m, token })) as { ok: boolean; r?: unknown } | undefined;
  return r?.ok ? r.r : null;
};

function row(text: string, sub: string, onClick: () => void, name?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "row";
  if (name) b.setAttribute("aria-label", name);
  const t = document.createElement("span");
  t.className = "title";
  t.textContent = text;
  b.appendChild(t);
  if (sub) {
    const s = document.createElement("span");
    s.className = "sub";
    s.textContent = sub;
    b.appendChild(s);
  }
  b.addEventListener("click", (e) => {
    if (guard.take(e)) onClick();
    else refused();
  });
  return b;
}

/** Firefox (D78): this frame can't tell whether it's really showing, so a press here
 *  never fills. It opens the toolbar panel, with this login at the top, where a page can't
 *  cover anything and one more click fills. Told to the background first, so the panel
 *  finds it. The background opens the panel: Firefox gives a frame in a page no action
 *  API, and from Firefox 149 opening it needs no gesture. Before that, it says where to click. */
function handOff(e: Event, picked?: Candidate) {
  if (!e.isTrusted) return;
  void call({ t: "menuHandoff", itemId: picked?.id });
  void call({ t: "menuOpenPopup" }).then((answer) => {
    // Only true means it opened; a refusal comes back as an object.
    const opened = answer === true;
    root.textContent = "";
    if (opened) note(picked ? `${picked.title} is at the top of the Promptly Passwords panel. Click Fill there.` : "Promptly Passwords is open in your toolbar.");
    else note(`Click the Promptly Passwords button in your toolbar.${picked ? ` ${picked.title} will be at the top, ready to fill.` : ""}`);
    if (!opened || !picked) return;
    // The panel shuts when it loses focus, so there's a way back to it.
    const again = document.createElement("button");
    again.type = "button";
    again.className = "row";
    again.textContent = "Open it again";
    again.addEventListener("click", (ev) => handOff(ev, picked));
    root.appendChild(again);
  });
}

const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? ""));
const where = (origin: string) => origin.replace(/^https?:\/\//, "");
/** Nothing leaves the computer on the way there. */
const onThis = (origin: string) => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(origin);

/** In the app's own browser (D187): asks here, over the box, and fills on a second press. It
 *  says what goes in, and names every other site whose boxes are among them. */
async function fillCard(picked: Candidate, sure?: CardAsk) {
  const out = (await call({ t: "menuCard", itemId: picked.id, ...(sure ? { sure: true, frames: sure.frames } : {}) })) as { ok: boolean; ask?: CardAsk } | null;
  if (out?.ok) return;
  if (!out?.ask) return handOffPicked(picked);
  const { ask } = out;
  root.textContent = "";
  note(`Fill ${picked.title} on ${where(ask.site)}?`, "heading ask");
  const what = list(ask.fills);
  if (what) note(`${what[0].toUpperCase()}${what.slice(1)}.`);
  if (ask.frames.length) note(`The boxes for it belong to ${list(ask.frames.map(where))}.`);
  if ([ask.site, ...ask.frames].some((o) => o.startsWith("http:") && !onThis(o))) note("This page isn't encrypted: others on the network could read it.", "warn");
  const acts = document.createElement("div");
  acts.className = "acts";
  const go = row("Fill", "", () => void fillCard(picked, ask), `Fill ${picked.title}`);
  go.classList.add("go");
  acts.append(row("Not now", "", () => void render()), go);
  root.appendChild(acts);
  guard.rendered();
}

/** Cards and addresses for a card or address box (D137). In the app a pick asks right here
 *  (D187). Anywhere else it opens the toolbar panel with it at the top, which asks.
 *  True when the box is one of theirs and nothing else, so "no saved logins" isn't said. */
function sitelessRows(r: { kinds?: string[]; cards?: Candidate[] }, button: (c: Candidate) => HTMLButtonElement, open: () => HTMLButtonElement): boolean {
  const kinds = r.kinds ?? [];
  const card = kinds.includes("card");
  const identity = kinds.includes("identity");
  if (!card && !identity) return false;
  const rows = r.cards ?? [];
  for (const c of rows.slice(0, 6)) root.appendChild(button(c));
  // The app asks right here, so there's nothing to say about a panel.
  if (rows.length && APP_BUILD) return kinds.every((k) => k === "card" || k === "identity");
  if (rows.length) note(card ? "Opens the panel, which asks before it fills your card." : "Opens the panel, which asks before it fills.");
  else {
    note(card ? "No saved cards." : "No saved addresses.");
    root.appendChild(open());
  }
  return kinds.every((k) => k === "card" || k === "identity");
}

/** Firefox's menu: this site's logins, and each one opens the panel. */
async function renderHandoff() {
  const r = (await call({ t: "menuList" })) as { locked: boolean; candidates: Candidate[]; handoff?: boolean; kinds?: string[]; cards?: Candidate[]; relayed?: boolean } | null;
  if (!r || (!r.locked && !r.handoff)) {
    note("To fill here, click the Promptly Passwords button in your toolbar.");
    return;
  }
  const plain = (text: string, sub: string, picked: Candidate | undefined, name: string) => {
    // Built like row(), but nothing here fills, so there's no press to judge.
    const b = document.createElement("button");
    b.type = "button";
    b.className = "row";
    b.setAttribute("aria-label", name);
    const t = document.createElement("span");
    t.className = "title";
    t.textContent = text;
    b.appendChild(t);
    if (sub) {
      const u = document.createElement("span");
      u.className = "sub";
      u.textContent = sub;
      b.appendChild(u);
    }
    b.addEventListener("click", (e) => handOff(e, picked));
    return b;
  };
  if (r.locked) {
    note("Your vault is locked.");
    root.appendChild(plain("Open Promptly Passwords", "", undefined, "Open Promptly Passwords"));
    return;
  }
  const onlySiteless = sitelessRows(r, (c) => plain(c.title, c.username, c, `Pick ${c.title}`), () => plain("Open Promptly Passwords to add one", "", undefined, "Open Promptly Passwords"));
  if (onlySiteless || r.relayed) {
    if (r.relayed && !onlySiteless) root.appendChild(plain("Open Promptly Passwords", "", undefined, "Open Promptly Passwords"));
    return;
  }
  for (const c of r.candidates.slice(0, 6)) root.appendChild(plain(c.title, c.username, c, `Pick ${c.title}`));
  if (!r.candidates.length) {
    note("No saved logins for this site.");
    root.appendChild(plain("Open Promptly Passwords", "", undefined, "Open Promptly Passwords"));
    return;
  }
  note(APP_BUILD ? "It opens in Passwords, where you fill it in with one click." : "Firefox can't confirm this menu is really showing, so filling finishes in the toolbar panel.");
}

/** A card or address picked where the press was judged (Chromium): the panel opens with
 *  it at the top. */
function handOffPicked(picked: Candidate) {
  void call({ t: "menuHandoff", itemId: picked.id });
  void call({ t: "menuOpenPopup" }).then((answer) => {
    root.textContent = "";
    note(answer === true ? `${picked.title} is at the top of the Promptly Passwords panel. Click Fill there.` : `Click the Promptly Passwords button in your toolbar. ${picked.title} will be at the top, ready to fill.`);
    guard.rendered();
  });
}

/** It didn't count. Doesn't take the rows away: the person's looking now, and can press again. */
function refused() {
  document.getElementById("refused")?.remove();
  const d = document.createElement("div");
  d.id = "refused";
  d.className = "note";
  d.textContent = guard.why() === "hidden"
    ? "That click didn't count, as this menu wasn't fully in view. Click again, or use the toolbar button."
    : "That click came as the menu opened, so it didn't count. Click again to fill.";
  root.prepend(d);
  guard.rendered();
}

function note(text: string, className = "note") {
  const d = document.createElement("div");
  d.className = className;
  d.textContent = text;
  root.appendChild(d);
}

/** The page's own host, for a warning that names it. */
function hostIn(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
}

function toToolbar() {
  root.textContent = "";
  note("To be safe, fill this one from the toolbar button.");
  root.appendChild(row("Open Promptly Passwords", "", () => call({ t: "menuOpenPopup" })));
  guard.rendered();
}

type MailRow = { id: string; domain: string; ago: string; code: string | null; linkHost: string | null };

/** A link goes somewhere at once and can't be taken back, and an email's sender is only
 *  what the email says it is. So it's never one click. */
function askBeforeLink(m: MailRow) {
  root.textContent = "";
  note(`An email says it's from ${m.domain}, and has a sign-in link to ${m.linkHost}. Email senders can be forged. Only open it if you just asked for it.`);
  root.appendChild(row("Don't open it", "", () => void render()));
  root.appendChild(
    row(`Open ${m.linkHost}`, "", async () => {
      const out = (await call({ t: "menuMailLink", id: m.id, confirmed: true })) as { ok: boolean } | null;
      if (!out?.ok) toToolbar();
    }, `Open sign-in link to ${m.linkHost}`),
  );
  guard.rendered();
}

/** Shown while the vault was locked. Once it's open, what it says isn't true any more. */
let waitingForUnlock = false;
ext.runtime.onMessage.addListener((m: { t?: string }) => {
  if (m?.t !== "unlocked" || !waitingForUnlock) return false;
  waitingForUnlock = false;
  void render();
  return false;
});

async function render() {
  root.textContent = "";
  guard.rendered();
  // Nothing here can tell a person from a hidden cover, so it doesn't pretend to: a pick
  // only opens the toolbar panel.
  if (!inlineCanAct()) return renderHandoff();
  const r = (await call({ t: "menuList" })) as { locked: boolean; candidates: Candidate[]; url?: string; site?: string; lookalike?: string | null; kinds?: string[]; cards?: Candidate[]; relayed?: boolean; mail?: MailRow[]; otherMail?: string[]; passkeys?: { key: string; credentialId: string; userName: string; rpId: string }[] } | null;
  if (!r) return note("Can't reach Promptly Passwords.");
  if (r.locked) {
    note("Your vault is locked.");
    root.appendChild(row("Open Promptly Passwords", "", () => call({ t: "menuOpenPopup" })));
    guard.rendered();
    waitingForUnlock = true;
    return;
  }
  // A card or an address: picked here, filled from the panel after it asks (D137). The
  // press still has to be one a person could see, so a hidden menu opens nothing.
  // In the app it's filled from here, after a question (D187), unless it wants the password again.
  const toPanel = (c: Candidate) => row(c.title, c.username, () => (APP_BUILD && !c.reprompt ? void fillCard(c) : handOffPicked(c)), `Pick ${c.title}`);
  const openPanel = (label: string) => row(label, "", () => call({ t: "menuOpenPopup" }));
  if (r.relayed) {
    // Drawn by a bigger frame for a box in a small one: it only suggests.
    if (!sitelessRows(r, toPanel, () => openPanel("Open Promptly Passwords to add one"))) root.appendChild(openPanel("Open Promptly Passwords to fill this"));
    guard.rendered();
    return;
  }
  for (const k of r.passkeys ?? []) {
    root.appendChild(
      row(`Sign in with a passkey: ${k.userName || k.rpId}`, `From your vault, for ${k.rpId}`, async () => {
        const out = (await call({ t: "menuPasskey", key: k.key, credentialId: k.credentialId })) as { ok: boolean } | null;
        if (!out?.ok) toToolbar();
      }, `Sign in with a passkey as ${k.userName || k.rpId}`),
    );
  }
  // Shown as text and filled only on a click: what's in an email is untrusted.
  for (const m of r.mail ?? []) {
    if (m.code) {
      root.appendChild(
        row(`Code from email: ${m.code}`, `from ${m.domain}, ${m.ago}`, async () => {
          const out = (await call({ t: "menuMailCode", id: m.id })) as { ok: boolean } | null;
          if (!out?.ok) note("To be safe, type this one in yourself.");
        }, `Fill code from ${m.domain}`),
      );
    }
    if (m.linkHost) {
      root.appendChild(row(`Sign-in link from ${m.domain}?`, `${m.ago}. Says it's from there. Senders can be forged.`, () => askBeforeLink(m), `Sign-in link from ${m.domain}`));
    }
  }
  for (const domain of r.otherMail ?? []) {
    note(`An email from ${domain} has a code. It isn't from this site, so it's not offered here.`);
  }
  // A lookalike is never offered a login (D49). It's said plainly, so the person knows why.
  if (r.lookalike) note(`This is ${hostIn(r.url) || "a different site"}. Your login for ${r.lookalike} isn't offered here.`, "warn");
  const fillRow = (c: Candidate) =>
    row(c.title, c.username, async () => {
      const out = (await call({ t: "menuPick", itemId: c.id })) as { ok: boolean; reason?: string } | null;
      if (!out?.ok) toToolbar();
    }, `Fill ${c.title}`);
  const own = r.candidates.filter((c) => !c.other);
  const others = r.candidates.filter((c) => c.other);
  for (const c of own.slice(0, 6)) root.appendChild(fillRow(c));
  // Logins for other services on this domain stay out of the way: shown only when there's
  // nothing for this one, under their own heading. The toolbar panel always lists them.
  if (!own.length && others.length) {
    note(`Other logins for ${r.site || "this domain"}`, "heading");
    for (const c of others.slice(0, 4)) root.appendChild(fillRow(c));
  }
  const kinds = r.kinds ?? [];
  const onlySiteless = sitelessRows(r, toPanel, () => openPanel("Open Promptly Passwords to add one"));
  if (!r.candidates.length && !r.lookalike && !onlySiteless) note("No saved logins for this site.");
  const generate = async (itemId?: string) => {
    const out = (await call({ t: "menuGenerate", itemId })) as { ok: boolean } | null;
    if (!out?.ok) toToolbar();
  };
  const changeable = own.filter((c) => !c.reprompt);
  if (kinds.includes("change-password") && changeable.length > 1) {
    // A new password belongs to one account, and which one isn't ours to guess.
    for (const c of changeable.slice(0, 3)) {
      root.appendChild(row(`New password for ${c.username || c.title}`, "Kept until the site accepts it", () => void generate(c.id)));
    }
  } else if (kinds.includes("signup") || kinds.includes("change-password")) {
    root.appendChild(row("Generate a password", "", () => void generate()));
  }
  guard.rendered();
}

window.addEventListener("message", (e) => e.stopImmediatePropagation(), true);
// The box on the page fits what's here, so nothing empty sits over the page.
new ResizeObserver(() => void call({ t: "menuSize", h: root.getBoundingClientRect().height })).observe(root);
void render();
