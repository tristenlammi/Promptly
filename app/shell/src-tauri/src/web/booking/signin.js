// Signs in to a site with a login the app took out of Passwords. It runs where `agent.js` does,
// beside the page and out of its sight, in the page itself and never in a frame. It finds the
// form, fills it in and presses the form's own button. What it says back holds nothing of what
// was filled in.
(() => {
  if (globalThis.ppSignIn) return;

  const SIGN = /\b(log ?-?in|log ?-?on|sign ?-?in|sign ?-?on|anmelden|einloggen|connexion|se connecter|iniciar sesi[óo]n|acceder|accedi|inloggen|aanmelden)\b/i;
  const GO = /^(next|continue|submit|go|ok|enter|proceed|weiter|suivant|siguiente|avanti|volgende|verify|confirm)\b/i;
  /** Buttons that do something else with a sign-in form. */
  const OTHER = /\b(google|apple|facebook|microsoft|amazon|twitter|github|sso|passkey|forgot|reset|trouble|create|register|sign ?-?up|join|guest|without|cancel|back|close|show|hide|reveal|email me|text me|magic|qr|resend|send (a |me )|another way|different)\b/i;
  const NEW = /\b(new|create|choose|confirm|repeat|re-?(type|enter)|again)\b/i;
  const CODE = /one-time|\botp\b|\b[2m]fa\b|two[- ]?(factor|step)|(verification|security|auth\w*|login|sign-?in|access|one[- ]?time|sms|[46]-digit) ?-?(code|pin)\b|enter (the|your) code|^code$/i;
  const NOT_CODE = /post|zip|promo|coupon|voucher|discount|gift|refer|area|country|sort|booking|member/i;
  const NO = /incorrect|wrong|invalid|not (valid|match|recogni[sz]ed|correct|found)|(doesn'?t|don'?t|didn'?t|does not|do not|did not) (match|recogni[sz]e|work)|try again|failed|locked|falsch|ung[üu]ltig|incorrecte?|incorrect[ao]/i;
  const DEVICE = /(new|unrecogni[sz]ed|unknown|this) (device|browser|location)|unusual|suspicious|verify (that )?(it'?s|it is) (really )?you|confirm (that )?(it'?s|it is) you|check your (email|e-mail|inbox|phone)|approve (this|the) (sign|log)/i;

  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const says = (e) => `${e.getAttribute("autocomplete") || ""} ${pp.labelOf(e)} ${e.getAttribute("placeholder") || ""} ${(e.name || "").replace(/[_-]+/g, " ")} ${(e.id || "").replace(/[_-]+/g, " ")}`;
  const own = (e) => e.ownerDocument === document;
  const isText = (e) => e.localName === "input" && ["text", "email", "tel", "search", "", "number"].includes(e.type);
  const around = (e) => e.form || e.closest("[role=dialog],dialog,section,main") || document.body;

  const codes = () => pp.fields().filter((e) => own(e) && (isText(e) || e.type === "password") && !e.readOnly && (/one-time-code/.test(e.autocomplete || "") || (CODE.test(says(e)) && !NOT_CODE.test(says(e)))));
  /** Six little boxes, one for each digit. */
  const digits = () => {
    const small = pp.fields().filter((e) => own(e) && (isText(e) || e.type === "password") && e.maxLength === 1);
    return small.length >= 4 && small.length <= 8 ? small : [];
  };

  function form() {
    const all = pp.fields().filter((e) => own(e) && !e.readOnly);
    const isCode = new Set([...codes(), ...digits()]);
    const secrets = all.filter((e) => e.type === "password" && !isCode.has(e));
    // Where a password is made up, nothing is signed in to.
    const old = secrets.filter((p) => p.autocomplete !== "new-password" && !NEW.test(says(p)) && secrets.filter((q) => around(q) === around(p)).length === 1);
    const pass = old.find((p) => p.autocomplete === "current-password") || old.find((p) => SIGN.test(around(p).innerText)) || (secrets.length === 1 ? old[0] : null) || null;
    const names = all.filter((e) => isText(e) && !isCode.has(e) && e.type !== "search" && e.type !== "number");
    const isName = (e) => e.autocomplete.includes("username") || e.type === "email" || /\b(user|login|e-?mail|account|member|phone|mobile)/i.test(says(e));
    if (pass) {
      const mine = names.filter((e) => around(e) === around(pass) && e.compareDocumentPosition(pass) & 4);
      const user = mine.find((e) => e.autocomplete.includes("username")) || [...mine].reverse().find(isName) || mine[mine.length - 1] || null;
      // More than that is asked of somebody new.
      if (mine.length > 2) return {};
      return { pass, user };
    }
    if (secrets.length) return {};
    const user = names.find((e) => {
      if (!isName(e)) return false;
      const by = around(e);
      if (names.filter((x) => around(x) === by).length !== 1) return false;
      return e.autocomplete.includes("username") || (SIGN.test(`${by.innerText} ${document.title} ${location.pathname.replace(/[/_-]+/g, " ")} ${document.querySelector("h1")?.innerText || ""}`) && !!button(by));
    });
    return { user: user || null };
  }

  function button(by) {
    const all = [...by.querySelectorAll("button,input[type=submit],input[type=button],input[type=image],[role=button],a[role=button]")].filter((b) => b.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true);
    const name = (b) => clean(`${pp.nameOf(b)} ${b.getAttribute("aria-label") || ""}`);
    const fine = all.filter((b) => !OTHER.test(name(b)));
    return fine.find((b) => SIGN.test(name(b))) || fine.find((b) => GO.test(name(b))) || fine.find((b) => b.type === "submit") || null;
  }

  function put(e, value) {
    e.scrollIntoView({ block: "center", behavior: "instant" });
    e.focus({ preventScroll: true });
    // As a person's typing: pages of today only believe it in this way.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, value);
    pp.keep(e);
    e.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText" }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const bare = (h) => h.replace(/^www\./, "");
  /** Where the form is sent has to be the site the login is for. */
  function sendsHome(f) {
    if (!f) return true;
    let to;
    try {
      to = new URL(f.getAttribute("action") || "", document.baseURI);
    } catch {
      return false;
    }
    if (to.protocol === "javascript:") return true;
    const [a, b] = [bare(to.hostname), bare(location.hostname)];
    return to.protocol === location.protocol && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  globalThis.ppSignIn = {
    /** What there is to fill in here. A page that asks about the device says little else; the page of
     *  somebody who is in can say "check your email" somewhere too. */
    look() {
      const { user, pass } = form();
      const text = clean(document.body?.innerText).slice(0, 6000);
      const code = codes().length > 0 || digits().length > 0;
      return { top: window === top, origin: location.origin, user: !!user, pass: !!pass, code, no: NO.test(text), device: text.length < 1500 && DEVICE.test(text) };
    },
    /** `at`: the address the login was asked for. The page may be another by now. */
    async fill({ at, username, password, code }) {
      if (window !== top || location.origin !== new URL(at).origin) return { moved: true };
      let last;
      if (code) {
        const boxes = digits();
        if (boxes.length) boxes.forEach((e, i) => put(e, code[i] || ""));
        else if (codes()[0]) put(codes()[0], code);
        else return { gone: true };
        last = boxes[boxes.length - 1] || codes()[0];
      } else {
        const { user, pass } = form();
        if (!user && !pass) return { gone: true };
        for (const e of [user, pass]) if (e && !sendsHome(e.form)) return { elsewhere: true };
        if (user && username && user.value !== username) put(user, username);
        else if (user) pp.keep(user);
        if (pass) put(pass, password);
        last = pass || user;
      }
      const f = last.form;
      const by = around(last);
      const b = button(by);
      // Many a button comes to life only once something is filled in.
      for (let i = 0; i < 15 && b?.disabled; i++) await wait(100);
      if (location.origin !== new URL(at).origin) return { moved: true };
      const person = pp.human();
      if (person) return { human: person };
      // Six boxes often send themselves.
      if (code && !last.isConnected) return { pressed: true };
      const b2 = b?.isConnected ? b : button(by);
      if (b2 && !b2.disabled) b2.click();
      else if (f) f.requestSubmit();
      else for (const t of ["keydown", "keypress", "keyup"]) last.dispatchEvent(new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      return { pressed: true };
    },
  };
})();
