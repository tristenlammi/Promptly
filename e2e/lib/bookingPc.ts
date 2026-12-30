// A pretend computer that books: what the Promptly app for Windows is to the server, made of
// Playwright's pages. It dials in like the app does (backend/app/computer_models/link.py) and
// runs the app's own `agent.js` in its pages, so the buttons are stopped by the real thing.
//
// What the app does in Rust is worked out here again, in short: app/shell/src-tauri/src/web/booking
// (steps.rs for the tools, login.rs for signing in, mask.rs for what is not said back). When the
// words change there, they change here.
import fs from "node:fs";
import path from "node:path";

import type { Browser, BrowserContext, Page } from "@playwright/test";

const DRIVER = fs.readFileSync(path.join(import.meta.dirname, "../../app/shell/src-tauri/src/web/agent.js"), "utf8");

type Row = Record<string, unknown>;
type Ask = Row & { why: string; label?: string };
type Handed = { text?: string; image?: string; ask?: Ask };
export type Login = { id: string; title: string; name: string; password: string };
type Job = { id: string; run: string; tool: string; args: Row; allowed?: string };
type Linked = { id: string; key: string };

const say = (text: string): Handed => ({ text });

export class BookingPc {
  /** Every step that came, as it came. */
  readonly jobs: Job[] = [];
  /** What was let through a button, and how often it was really pressed. */
  readonly pressed: string[] = [];
  /** Every word that went back to the server, but for pictures. */
  readonly sent: string[] = [];
  /** How often the window was asked for. */
  shown = 0;
  /** How many pictures were asked for by who looks on. */
  watched = 0;
  /** Before each step, so there is something to watch. */
  slow = 0;
  logins: Login[] = [];
  locked = false;
  /** Cuts the line once, right after this tool was done and before the answer is sent. */
  cutAfter: ((job: Job) => boolean) | null = null;

  private ws: WebSocket | null = null;
  private context: BrowserContext | null = null;
  private tabs = new Map<number, Page>();
  private next = 1;
  private front = 0;
  private typed = false;
  private hidden: string[] = [];
  private run = "";
  private answers = new Map<string, Promise<Row>>();
  private busy: Promise<unknown> = Promise.resolve();
  private closed = false;
  private closing: Promise<void> = Promise.resolve();

  private constructor(private browser: Browser, private base: string, private linked: Linked) {}

  /** Connects a computer to the person of this page, the way the app asks for it. */
  static async link(page: Page, auth: string, base: string, name = "STUDY-PC"): Promise<BookingPc> {
    const post = async (url: string, data: Row, headers?: Record<string, string>) => {
      const r = await page.request.post(`/api/computer-models/link/${url}`, { data, headers });
      if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
      return (await r.json()) as Record<string, string>;
    };
    const { code, secret } = await post("start", { name, platform: "windows" });
    await post("allow", { code }, { Authorization: auth });
    const got = await post("collect", { secret });
    const pc = new BookingPc(page.context().browser()!, base, { id: got.id, key: got.key });
    await pc.dial();
    return pc;
  }

  get id() {
    return this.linked.id;
  }

  async dial(on = true): Promise<void> {
    const ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/api/computer-models/ws`);
    this.ws = ws;
    await new Promise<void>((ok, no) => {
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", ...this.linked }));
      ws.onerror = () => no(new Error("the line did not open"));
      ws.onclose = () => no(new Error("the line was closed"));
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as Row;
        if (m.t === "welcome") {
          this.tell({ t: "hands", on, v: 1 });
          ok();
        } else if (m.t === "ping") this.tell({ t: "pong" });
        else if (m.t === "hand") void this.hand(m as unknown as Job);
        else if (m.t === "hand_show") this.shown++;
        else if (m.t === "hand_watch") void this.look(String(m.run));
        else if (m.t === "hand_end" && m.run === this.run) void this.end();
      };
    });
  }

  /** The line breaks, as when the computer sleeps. What it was doing stays. */
  hangUp(): void {
    if (this.ws) this.ws.onclose = null;
    this.ws?.close();
    this.ws = null;
  }

  /** The person at the computer: does something in the page and presses Done. */
  async byHand(what: (page: Page) => Promise<unknown>): Promise<void> {
    await what(this.tabs.get(this.front)!);
    this.done();
  }
  done(): void {
    this.tell({ t: "hand_done", run: this.run });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.hangUp();
    await this.end();
  }

  private tell(m: Row): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.sent.push(JSON.stringify(m, (k, v) => (k === "image" ? "(a picture)" : v)));
    this.ws.send(JSON.stringify(m));
  }

  /** A picture for who looks on, whatever the steps are doing. */
  private async look(run: string): Promise<void> {
    await new Promise((ok) => setTimeout(ok, 400));
    const p = this.tabs.get(this.front);
    const image = run === this.run && (await p?.screenshot({ type: "jpeg", quality: 45 }).catch(() => null));
    this.watched++;
    this.tell({ t: "hand_view", run, ...(image ? { image: `data:image/jpeg;base64,${image.toString("base64")}` } : {}) });
  }

  private async end(): Promise<void> {
    const old = this.context;
    this.context = null;
    this.tabs.clear();
    this.answers.clear();
    [this.run, this.typed, this.hidden, this.front] = ["", false, [], 0];
    // Whoever ends it second waits for the first.
    if (old) this.closing = old.close().catch(() => {});
    await this.closing;
  }

  /** The same id is never done twice: asked again, it gets the answer it had. */
  private async hand(job: Job): Promise<void> {
    let answer = this.answers.get(job.id);
    if (!answer) {
      this.jobs.push(job);
      const mine = this.busy.then(() => this.answer(job));
      this.busy = mine;
      answer = mine;
      this.answers.set(job.id, answer);
    }
    const row = await answer;
    if (this.cutAfter?.(job)) {
      this.cutAfter = null;
      this.hangUp();
      setTimeout(() => void (this.closed || this.dial()), 1500);
      return;
    }
    this.tell(row);
  }

  private async answer(job: Job): Promise<Row> {
    if (this.run && this.run !== job.run) return { t: "handed", id: job.id, ok: false, error: "This computer is busy with another booking." };
    this.run = job.run;
    await new Promise((ok) => setTimeout(ok, this.slow));
    try {
      const { text, image, ask } = await this.step(job);
      const out: Row = { t: "handed", id: job.id, ok: true };
      if (text !== undefined) out.text = this.masked(text);
      if (image) out.image = image;
      if (ask) out.ask = ask;
      return out;
    } catch (e) {
      return { t: "handed", id: job.id, ok: false, error: this.masked(e instanceof Error ? e.message : String(e)) };
    }
  }

  private masked(text: string): string {
    return this.hidden.reduce((t, h) => t.split(h).join("(your details)"), text);
  }

  // ---- the pages ------------------------------------------------------------------------------

  private async driver(p: Page, what: string, args: unknown): Promise<Row | null> {
    const script = `(() => { ${DRIVER}\npp.booking(${JSON.stringify({ typed: this.typed })});\nreturn pp.${what}(${JSON.stringify(args)}); })()`;
    const r = (await p.evaluate(script)) as Row | null;
    if (r && typeof r === "object" && typeof r.error === "string") throw new Error(r.error);
    return r;
  }

  private async settled(p: Page): Promise<void> {
    await p.waitForTimeout(150);
    await p.waitForLoadState("load", { timeout: 15_000 }).catch(() => {});
    await p.waitForTimeout(100);
  }

  private page(id: number, r: Row): string {
    const place = r.place ? `${String(r.place)}\n` : "";
    const part = Number(r.parts ?? 1) > 1 ? `Part ${String(r.part)} of ${String(r.parts)}.\n` : "";
    return `Tab ${id}: ${String(r.title)}\n${String(r.url)}\n${place}${part}\n${String(r.text) || "(nothing that can be read)"}`;
  }

  private asked(id: number, p: Page, r: Row): Ask {
    return { why: String(r.why), label: String(r.label ?? ""), step: r.step === true, host: new URL(p.url()).hostname, url: p.url(), title: String(r.title ?? ""), tab: id };
  }

  private async after(id: number, p: Page, note = ""): Promise<Handed> {
    await this.settled(p);
    const done = `Done. ${note}`.trim();
    const news = await this.driver(p, "news", null);
    if (news === null) return say(`${done}\n${this.page(id, (await this.driver(p, "read", { most: 7000 }))!)}`);
    const fresh = String(news.fresh ?? "");
    const gone = Number(news.gone ?? 0);
    const changed = fresh ? `New or changed on the page:\n${fresh}` : gone ? `${gone} lines are gone from the page, and nothing is new.` : "Nothing on the page changed.";
    return say(`${done} Still ${p.url()}. ${String(news.place ?? "")}\n${changed}`);
  }

  private async inTheWay(id: number, p: Page, done: Handed): Promise<Handed> {
    if (done.ask) return done;
    const check = await this.driver(p, "human", null);
    return check ? { ...done, ask: this.asked(id, p, check) } : done;
  }

  private async step({ tool, args, allowed }: Job): Promise<Handed> {
    if (tool === "tabs") return say(["Your tabs:", ...[...this.tabs].map(([id, p]) => `${id}: ${p.url()}`)].join("\n"));
    if (tool === "open") {
      this.context ??= await this.browser.newContext();
      const p = await this.context.newPage();
      const id = this.next++;
      this.tabs.set(id, p);
      this.front = id;
      await p.goto(String(args.url));
      await this.settled(p);
      return this.inTheWay(id, p, say(this.page(id, (await this.driver(p, "read", { most: 9000 }))!)));
    }
    const id = Number(args.tab ?? this.front);
    const p = this.tabs.get(id);
    if (!p) throw new Error("Nothing is open yet. Use open with an address.");
    this.front = id;
    if (tool === "close") {
      await p.close();
      this.tabs.delete(id);
      return say("Closed.");
    }
    await this.settled(p);
    switch (tool) {
      case "read":
        return this.inTheWay(id, p, say(this.page(id, (await this.driver(p, "read", { part: args.part ?? 1, find: args.find }))!)));
      case "look":
        await this.driver(p, "quiet", null);
        return { image: `data:image/jpeg;base64,${(await p.screenshot({ type: "jpeg", quality: 60 })).toString("base64")}` };
      case "scroll":
        return this.after(id, p, String((await this.driver(p, "scroll", args))?.note ?? ""));
      case "back":
        await p.goBack();
        return this.inTheWay(id, p, await this.after(id, p));
      case "wait":
        await p.waitForTimeout(500);
        return this.inTheWay(id, p, await this.after(id, p));
      case "again":
        return this.inTheWay(id, p, await this.after(id, p));
      case "sign_in":
        return this.signIn(id, p, args.login as string | undefined);
      case "click":
      case "type": {
        if (tool === "type" && args.private === true) {
          this.hidden.push(String(args.text));
          this.typed = true;
        }
        const r = (await this.driver(p, tool, { ...args, allowed: allowed ?? null }))!;
        if (r.about === true) this.typed = true;
        if (r.ask) return { ask: this.asked(id, p, r.ask as Row) };
        if (allowed) this.pressed.push(allowed);
        const did = r.did ? `${tool === "click" ? "Clicked" : "Filled in"} "${String(r.did)}". ` : "";
        return this.inTheWay(id, p, await this.after(id, p, did + String(r.note ?? "")));
      }
      default:
        throw new Error("A booking can't do that on this computer.");
    }
  }

  /** login.rs in short: the vault is `logins`, and the form is the clinic's. */
  private async signIn(id: number, p: Page, wanted?: string): Promise<Handed> {
    const stop = (why: string, label: string, more: Row = {}): Handed => ({ ask: { ...this.asked(id, p, { why, label }), ...more } });
    const name = p.locator("input[autocomplete=username]");
    if (!(await name.count())) throw new Error("There is no sign-in form on this page. Open the site's sign-in page first.");
    if (this.locked) return stop("unlock", "Unlock Passwords on your computer, or sign in there yourself");
    if (!this.logins.length) return stop("sign_in", "Sign in");
    if (!wanted && this.logins.length > 1) return stop("login", "Which login?", { logins: this.logins.map(({ id: i, title, name: n }) => ({ id: i, title, name: n })) });
    const one = wanted ? this.logins.find((l) => l.id === wanted) : this.logins[0];
    if (!one) throw new Error("That login is not one of this site.");
    this.hidden.push(one.name, one.password);
    this.typed = true;
    await name.fill(one.name);
    if (!(await p.locator("input[type=password]").count())) await p.locator("main form button").click();
    await p.locator("input[type=password]").fill(one.password);
    await p.locator("main form button").click();
    await this.settled(p);
    if (await p.locator("input[type=password]").count()) return stop("sign_in", "The site did not accept the saved login");
    return this.inTheWay(id, p, await this.after(id, p, "Signed in with a saved login."));
  }
}
