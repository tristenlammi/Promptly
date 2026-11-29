import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import type { Step } from "@/api/projects";

import { PreviewLine } from "./chatParts";
import { FRAME_SANDBOX, OWN_FRAME_SANDBOX, PreviewFrame, PreviewView, frameAddress, isLocal, ownOrigin, showing, tidyPath, whyBoxed, type PreviewAddress, type PreviewInfo, type PreviewState } from "./preview";
import { activity, parts, previewWords } from "./workWords";

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);
const words = (el: ReactElement) => draw(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const URL = "/api/projects/pv/k3yK3yk3yK3yk3yK3yk3yK3yk3yK3yk3yK3yk3yK3y/";
const APP: PreviewInfo = { url: URL, mode: "port", port: 5173, static_dir: null, listening: true, running: true, exit: null, log: "ready on http://localhost:5173\n", opened_at: 0, sandbox: FRAME_SANDBOX };
const PAGES: PreviewInfo = { ...APP, mode: "static", port: null, static_dir: "", running: null, log: "" };

const view = (state: PreviewState | null, more: Partial<Parameters<typeof PreviewView>[0]> = {}) => (
  <PreviewView
    state={state}
    projectName="Shop site"
    folderName="shop-site"
    online
    computerName="Sam's PC"
    busy={false}
    typed="/"
    path=""
    turn={0}
    onTyped={noop}
    onGo={noop}
    onReload={noop}
    onStart={noop}
    onStop={noop}
    {...more}
  />
);

describe("the frame a preview is shown in", () => {
  it("is sandboxed, and never lets the page be this site", () => {
    const html = draw(<PreviewFrame src={URL} title="Preview of Shop site" />);
    const sandbox = /sandbox="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(sandbox).toBe(FRAME_SANDBOX);
    expect(sandbox.split(" ")).toContain("allow-scripts");
    for (const never of ["allow-same-origin", "allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-popups-to-escape-sandbox", "allow-storage-access-by-user-activation"]) {
      expect(sandbox).not.toContain(never);
    }
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('title="Preview of Shop site"');
    expect(html).toContain(`src="${URL}"`);
  });
});

describe("the address box", () => {
  it("takes a path, or the path of a whole address pasted from the app's own log", () => {
    expect(tidyPath("/")).toBe("");
    expect(tidyPath("")).toBe("");
    expect(tidyPath("  /cart?x=1 ")).toBe("cart?x=1");
    expect(tidyPath("docs/")).toBe("docs/");
    expect(tidyPath("http://localhost:5173/cart/2?a=b#top")).toBe("cart/2?a=b#top");
    expect(tidyPath("http://localhost:5173")).toBe("");
    expect(tidyPath("///x")).toBe("x");
  });

  it("can't be used to leave the preview", () => {
    // Whatever is typed is put after the preview's own address, as a path.
    for (const typed of ["//evil.example/x", "https://evil.example/steal", "\\\\evil\\share", "/\\evil.example", "javascript:alert(1)", " //x"]) {
      const path = tidyPath(typed);
      expect(path.startsWith("/")).toBe(false);
      expect(path).not.toContain("\\");
      expect(path).not.toMatch(/\s/);
      const whole = new globalThis.URL(`${URL}${path}`, "https://promptly.example");
      expect(whole.origin).toBe("https://promptly.example");
      expect(whole.pathname.startsWith(URL)).toBe(true);
    }
  });
});

describe("what the Preview tab shows", () => {
  it("says nothing is running, and offers what could be", () => {
    const text = words(view({ computer_online: true, preview: null, ports: [] }));
    expect(text).toContain("Nothing is running yet.");
    expect(text).toContain("Ask for a preview in the conversation, or start one:");
    expect(text).toContain("Serve this folder");
    expect(text).toContain("nothing is opened on your home network");
    expect(text).not.toContain("listening on");
    const html = draw(view({ computer_online: true, preview: null, ports: [5173, 8000] }));
    expect(html).toContain('data-testid="preview-port-5173"');
    expect(html).toContain('data-testid="preview-port-8000"');
    expect(words(view({ computer_online: true, preview: null, ports: [5173] }))).toContain("Something is listening on 5173: preview it");
    expect(html).not.toContain("<iframe");
  });

  it("shows the app in its frame, with a way to reload, go somewhere, open it by itself and stop it", () => {
    const html = draw(view({ computer_online: true, preview: APP, ports: [] }, { path: "cart", typed: "/cart" }));
    expect(html).toContain(`src="${URL}cart"`);
    expect(html).toContain(`href="${URL}cart"`);
    expect(html).toContain('rel="noopener noreferrer"');
    for (const id of ["preview-reload", "preview-path", "preview-open", "preview-stop", "preview-frame"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toContain('value="/cart"');
    const text = words(view({ computer_online: true, preview: APP, ports: [] }));
    expect(text).toContain("Port 5173 in the sandbox, on Sam's PC");
    expect(text).toContain("On your phone: open this project in Promptly there and choose Preview.");
    expect(text).toContain("What the app printed");
    expect(html).not.toContain('data-testid="preview-note"');
  });

  it("keeps no frame while the pane is off screen, and draws it afresh when shown again", () => {
    const hidden = draw(view({ computer_online: true, preview: APP, ports: [] }, { hidden: true }));
    expect(hidden).not.toContain("<iframe");
    expect(hidden).toContain('data-testid="preview-hidden"');
    // Its controls stay: only the running app is let go of.
    expect(hidden).toContain('data-testid="preview-stop"');
    const own = draw(view({ computer_online: true, preview: APP, ports: [] }, { hidden: true, address: { mode: "own" }, frameSrc: "http://pvx.localhost/__promptly/frame#t=x" }));
    expect(own).not.toContain("<iframe");
    const shown = draw(view({ computer_online: true, preview: APP, ports: [] }));
    expect(shown).toContain("<iframe");
    expect(shown).not.toContain('data-testid="preview-hidden"');
  });

  it("says in plain words when there is nothing to see yet, or no longer", () => {
    expect(words(view({ computer_online: true, preview: { ...APP, listening: false }, ports: [] }))).toContain("Nothing is answering on port 5173 yet. The page shows by itself as soon as the app is up.");
    expect(words(view({ computer_online: true, preview: { ...APP, running: false, exit: 1 }, ports: [] }))).toContain("The app has stopped (exit 1). Ask for it to be started again.");
    expect(words(view({ computer_online: false, preview: APP, ports: [] }, { online: false }))).toContain("Sam's PC is away. The preview comes back when it is connected again.");
    expect(words(view(null, { online: false }))).toContain("it needs the computer to be connected");
    expect(words(view(null, { failed: true }))).toContain("The preview couldn't be read.");
  });

  it("names what is shown, and never calls the sandbox anything else", () => {
    expect(showing(APP)).toBe("Port 5173 in the sandbox");
    expect(showing(PAGES)).toBe("The project folder, as pages");
    expect(showing({ ...PAGES, static_dir: "site" })).toBe("The folder site");
    for (const state of [{ computer_online: true, preview: null, ports: [5173] }, { computer_online: true, preview: APP, ports: [] }, { computer_online: true, preview: PAGES, ports: [] }] as PreviewState[]) {
      expect(words(view(state)).toLowerCase()).not.toMatch(/\broom\b|container|docker/);
    }
  });
});

describe("a preview at an address of its own", () => {
  const LABEL = "pv" + "a2b3c4d5e6f7".repeat(4) + "abcd";
  const PROBE = { label: LABEL, nonce: "abc", proof: "def" };
  const none: PreviewAddress = { domain: null, problem: null, probe: PROBE };
  const set: PreviewAddress = { domain: "*.preview.example.org", problem: null, probe: PROBE };
  const local = { protocol: "http:", hostname: "localhost", port: "8091" };
  const lan = { protocol: "http:", hostname: "192.168.1.20", port: "8091" };
  const real = { protocol: "https:", hostname: "ai.example.org", port: "" };

  it("is under localhost on this computer, under the preview domain over https, and nowhere otherwise", () => {
    expect(LABEL).toHaveLength(54);
    expect(ownOrigin(LABEL, local, null)).toBe(`http://${LABEL}.localhost:8091`);
    expect(ownOrigin(LABEL, { protocol: "http:", hostname: "127.0.0.1", port: "" }, null)).toBe(`http://${LABEL}.localhost`);
    expect(ownOrigin(LABEL, local, "*.preview.example.org")).toBe(`http://${LABEL}.localhost:8091`);
    expect(ownOrigin(LABEL, real, "*.preview.example.org")).toBe(`https://${LABEL}.preview.example.org`);
    expect(ownOrigin(LABEL, real, "*.pv.example.org:8443")).toBe(`https://${LABEL}.pv.example.org:8443`);
    // A phone on the home network reaches Promptly by a number: no address of its own from there.
    expect(ownOrigin(LABEL, lan, null)).toBeNull();
    expect(ownOrigin(LABEL, real, null)).toBeNull();
    // Never over plain http away from this computer, and never with a label or a domain of another shape.
    expect(ownOrigin(LABEL, { protocol: "http:", hostname: "ai.example.org", port: "" }, "*.preview.example.org")).toBeNull();
    for (const bad of ["", "evil.example/x#", LABEL + "x", LABEL.toUpperCase(), "pv.evil.example"]) expect(ownOrigin(bad, local, null)).toBeNull();
    for (const bad of ["preview.example.org", "*.evil.example/x", "*.a b"]) expect(ownOrigin(LABEL, real, bad)).toBeNull();
    expect(isLocal(local) && isLocal({ protocol: "http:", hostname: "[::1]", port: "" })).toBe(true);
    expect(isLocal(lan) || isLocal(real) || isLocal({ protocol: "http:", hostname: "nas.local", port: "" })).toBe(false);
  });

  it("says in plain words what a boxed preview can't do, and what would lift it", () => {
    const cant = "This app can't save sign-ins or data in this preview.";
    expect(whyBoxed(lan, none, null)).toBe(`${cant} Set a preview address in Admin, Projects to lift that.`);
    expect(whyBoxed(real, none, null)).toBe(`${cant} Set a preview address in Admin, Projects to lift that.`);
    expect(whyBoxed({ ...lan, hostname: "promptly.lan" }, set, null)).toBe(`${cant} Open Promptly at its https address to lift that.`);
    expect(whyBoxed(real, set, "unreachable")).toContain("The preview address (*.preview.example.org) couldn't be reached from this browser.");
    expect(whyBoxed(local, none, "unreachable")).toContain("doesn't open addresses ending in .localhost");
    expect(whyBoxed(local, none, "blocked")).toContain("would not let it keep its own address inside this page");
    expect(whyBoxed(real, { ...set, problem: "Promptly's own sign-in cookie is set for the whole of example.org." }, null)).toBe(`${cant} Promptly's own sign-in cookie is set for the whole of example.org.`);
    for (const said of [whyBoxed(lan, none, null), whyBoxed(real, set, "unreachable"), whyBoxed(local, none, "chosen")]) expect(said.startsWith(cant)).toBe(true);
  });

  it("is framed with an origin of its own, and still can't move the page around it", () => {
    const src = `${frameAddress(`http://${LABEL}.localhost:8091`)}#t=ticket&to=%2F`;
    expect(src).toBe(`/api/projects/preview-frame?h=${LABEL}.localhost%3A8091#t=ticket&to=%2F`);
    expect(frameAddress(`https://${LABEL}.preview.example.org`, true)).toBe(`/api/projects/preview-frame?h=${LABEL}.preview.example.org&try=1`);
    const html = draw(<PreviewFrame src={src} own title="Preview of Shop site" />);
    const sandbox = /sandbox="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(sandbox).toBe(OWN_FRAME_SANDBOX);
    expect(sandbox.split(" ").sort()).toEqual(["allow-downloads", "allow-forms", "allow-modals", "allow-popups", "allow-same-origin", "allow-scripts"]);
    for (const never of ["allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-popups-to-escape-sandbox"]) expect(sandbox).not.toContain(never);
    expect(html).toContain('referrerPolicy="no-referrer"');
    // The boxed frame never gets it, whatever else changes.
    expect(FRAME_SANDBOX).not.toContain("allow-same-origin");
  });

  it("shows which way a preview is being shown", () => {
    const state: PreviewState = { computer_online: true, preview: { ...APP, own: { label: LABEL, path: "/" } }, ports: [] };
    const src = `${frameAddress(`http://${LABEL}.localhost:8091`)}#t=ticket&to=%2Fcart`;
    const own = draw(view(state, { address: { mode: "own" }, frameSrc: src, path: "cart" }));
    expect(own).toContain('data-address="own"');
    expect(own).toContain("Own address");
    expect(own).toContain(`src="${src.replace(/&/g, "&amp;")}"`);
    expect(own).toContain(`sandbox="${OWN_FRAME_SANDBOX}"`);
    expect(own).not.toContain(`href="${URL}`); // a tab of its own needs its own way in: a button, not a link to the boxed address
    expect(own).not.toContain('data-testid="preview-boxed-why"');
    // Until its way in has come there is no frame at all, never the boxed one by mistake.
    expect(draw(view(state, { address: { mode: "own" }, frameSrc: null }))).not.toContain("<iframe");
    const why = "This app can't save sign-ins or data in this preview. Set a preview address in Admin, Projects to lift that.";
    const boxed = draw(view(state, { address: { mode: "boxed", why } }));
    expect(boxed).toContain('data-address="boxed"');
    expect(boxed).toContain(`src="${URL}"`);
    expect(boxed).toContain(`sandbox="${FRAME_SANDBOX}"`);
    expect(words(view(state, { address: { mode: "boxed", why } }))).toContain(why);
    // Still being worked out: boxed, and nothing said yet.
    expect(draw(view(state))).not.toContain('data-testid="preview-address"');
  });
});

describe("a Docker project's services in the Preview pane", () => {
  const LIST = <p data-testid="services">THE SERVICES</p>;

  it("offers them where nothing is running yet", () => {
    const html = draw(view({ computer_online: true, preview: null, ports: [8080] }, { services: LIST }));
    expect(html).toContain('data-testid="preview-services"');
    expect(html).toContain("THE SERVICES");
    // The other ways to start one are still there.
    expect(html).toContain('data-testid="preview-port-8080"');
    expect(html).toContain('data-testid="preview-folder"');
    // An ordinary project has no such list.
    expect(draw(view({ computer_online: true, preview: null, ports: [] }))).not.toContain("preview-services");
  });

  it("keeps them one press away while something is shown, closed until asked for", () => {
    const html = draw(view({ computer_online: true, preview: APP, ports: [] }, { services: LIST }));
    expect(html).toContain('data-testid="preview-services-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("THE SERVICES");
    expect(html).toContain('data-testid="preview-frame"');
    expect(draw(view({ computer_online: true, preview: APP, ports: [] }))).not.toContain("preview-services-toggle");
  });
});

describe("a preview the AI started, in the conversation", () => {
  const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });
  const started = (data: Record<string, unknown>, ok = true) => [
    step(1, "model", { text: "I'll start it." }),
    step(2, "tool", { call_id: "c1", name: "read_file", args: { path: "package.json" } }, "r1"),
    step(3, "result", { call_id: "c1", ok: true, data: { text: "{}" } }, "r1"),
    step(4, "tool", { call_id: "c2", name: "preview_start", args: { command: "npm run dev" } }, "r2"),
    step(5, "result", ok ? { call_id: "c2", ok: true, data } : { call_id: "c2", ok: false, error: "It ended at once.", code: "preview_failed" }, "r2"),
    step(6, "model", { text: "It is up." }),
  ];

  it("is one slim line of its own, outside the folded steps, with the way to open it", () => {
    const rows = activity(started({ open: true, showing: "port 5173", listening: true }), { status: "done" });
    const line = rows.find((r) => r.kind === "preview");
    const said = line?.text ?? "";
    expect(said).toBe("The AI started a preview of port 5173.");
    // The step itself stays in the step log; the line stands by itself in the conversation.
    const shape = parts(rows).map((p) => (p.kind === "steps" ? `steps:${p.rows.length}` : p.row.kind));
    expect(shape).toEqual(["words", "steps:2", "preview", "words"]);
    const opened: number[] = [];
    const html = draw(<PreviewLine text={said} onOpen={() => opened.push(1)} />);
    expect(html).toContain('data-testid="preview-line"');
    expect(words(<PreviewLine text={said} onOpen={noop} />)).toBe("The AI started a preview of port 5173. Open preview");
    // Taken back by a rewind: the line stays to read, with nothing to press.
    expect(words(<PreviewLine text={said} />)).toBe("The AI started a preview of port 5173.");
    expect(draw(<PreviewLine text={said} />)).toContain("disabled");
  });

  it("says when nothing answers yet, and is not drawn for a preview that didn't start", () => {
    expect(previewWords({ open: true, showing: "the folder site", listening: false })).toBe("The AI started a preview of the folder site. Nothing is answering there yet.");
    expect(previewWords({ open: true })).toBe("The AI started a preview of the project.");
    const failed = activity(started({}, false), { status: "done" });
    expect(failed.some((r) => r.kind === "preview")).toBe(false);
    // Still starting: no line until the computer has answered.
    const going = activity(started({}).slice(0, 4), { status: "running" });
    expect(going.some((r) => r.kind === "preview")).toBe(false);
    // Stopping one is an ordinary step.
    const stopped = activity([step(1, "tool", { call_id: "c1", name: "preview_stop", args: {} }, "r1"), step(2, "result", { call_id: "c1", ok: true, data: { stopped: true } }, "r1")], { status: "done" });
    expect(stopped.map((r) => r.kind)).toEqual(["tool"]);
  });
});

describe("the preview's bar at any width", () => {
  const RUNNING: PreviewState = { computer_online: true, ports: [], preview: APP };
  it("keeps every button, with words when there is room and icons with names when there isn't", () => {
    const wide = draw(view(RUNNING, { narrow: false, onWiden: noop, services: <span>svc</span> }));
    expect(wide).toContain('data-narrow="no"');
    expect(words(view(RUNNING, { narrow: false, services: <span>svc</span> }))).toMatch(/Services.*Stop/);
    const narrow = draw(view(RUNNING, { narrow: true, onWiden: noop, services: <span>svc</span> }));
    expect(narrow).toContain('data-narrow="yes"');
    // Stop and Services are still there, named for a screen reader and on hover; only their words go.
    expect(narrow).toMatch(/data-testid="preview-stop"/);
    expect(narrow).toMatch(/aria-label="Stop the preview"/);
    expect(narrow).toMatch(/aria-label="Services"/);
    expect(narrow).toMatch(/data-testid="preview-widen"/);
    expect(narrow).toMatch(/data-testid="preview-open"/);
    // The path box gives way first: it may shrink to nothing, the buttons never do.
    expect(narrow).toMatch(/data-testid="preview-path"[^>]*class="[^"]*min-w-0 flex-1/);
  });

  it("says that hiding the preview doesn't stop the app, and that Stop does", () => {
    const text = words(view(RUNNING));
    expect(text).toContain("Switching to another tab only hides the preview: the app keeps running in the sandbox. Stop ends it.");
  });

  it("widens to nearly the whole width and back", () => {
    expect(draw(view(RUNNING, { onWiden: noop, widened: false }))).toMatch(/aria-label="Widen the preview"/);
    expect(draw(view(RUNNING, { onWiden: noop, widened: true }))).toMatch(/aria-pressed="true"[^>]*aria-label="Back to the panel&#x27;s width"/);
    expect(draw(view(RUNNING))).not.toContain("preview-widen");
  });
});
