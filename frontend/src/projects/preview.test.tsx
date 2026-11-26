import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { FRAME_SANDBOX, PreviewFrame, PreviewView, showing, tidyPath, type PreviewInfo, type PreviewState } from "./preview";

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
