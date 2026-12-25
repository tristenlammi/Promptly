import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui";
import { getCommands, runCommand } from "@/lib/commands";
import { call } from "@/lib/engine";
import { SHOWCASE_THREAD_ID } from "@/lib/engine/mock";
import { loadSettings, useSettingsStore } from "@/stores/settings";
import { setupMockEngine } from "@/test/mockEngine";
import { getLayout, setLayout } from "@/app/layout";
import { Markdown } from "@/components/ui/markdown/Markdown";
import { BehindPreviews, PreviewPanel } from "./index";
import { usePreviewBus } from "./bus";
import { detectLocalUrls, stripAnsi } from "./detect";
import { back, canBack, canForward, emptyHistory, forward, current, visit, MAX_HISTORY } from "./history";
import { RETRY_EVERY_MS, RETRY_FOR_MS, useReachability } from "./probe";
import { MAX_REMEMBERED, rememberUrl, rememberedFor } from "./remember";
import { checkPreviewUrl, webAddress } from "./url";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const fetchMock = vi.fn();

beforeEach(async () => {
  window.location.hash = "#/";
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null));
  vi.stubGlobal("fetch", fetchMock);
  env = await setupMockEngine();
  await loadSettings();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  env.stop();
});

const renderPanel = (el: ReactElement) => render(el, { wrapper: TooltipProvider });
const address = () => screen.getByRole("textbox", { name: "Address" });
async function visitAddress(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.clear(address());
  await user.type(address(), `${text}{Enter}`);
}

describe("which addresses are allowed", () => {
  const allowed: [string, string][] = [
    ["http://localhost:5173", "http://localhost:5173/"],
    ["http://localhost:5173/", "http://localhost:5173/"],
    ["http://127.0.0.1:3000/a/b?x=1#y", "http://127.0.0.1:3000/a/b?x=1#y"],
    ["  http://LOCALHOST:8080/docs  ", "http://localhost:8080/docs"],
    ["localhost:4321", "http://localhost:4321/"],
    ["127.0.0.1:8000/x", "http://127.0.0.1:8000/x"],
    ["5173", "http://localhost:5173/"],
    [":3000", "http://localhost:3000/"],
    ["http://localhost", "http://localhost/"],
    ["http://localhost\\@evil.com", "http://localhost/@evil.com"],
  ];
  it.each(allowed)("allows %s", (input, url) => {
    expect(checkPreviewUrl(input)).toEqual({ ok: true, url });
  });

  const refused = [
    "",
    "   ",
    "http://localhost.evil.com",
    "http://localhost.evil.com:5173/",
    "http://evil.com/localhost",
    "http://evil.com?u=http://localhost:5173",
    "http://127.0.0.1@evil.com",
    "http://localhost:5173@evil.com/",
    "http://user:pw@localhost:5173/",
    "http://127.0.0.1.evil.com/",
    "http://localhost./",
    "http://0.0.0.0:3000",
    "http://[::1]:3000",
    "http://192.168.1.5:3000",
    "http://notlocalhost:3000",
    "https://example.com",
    "https://localhost:5173",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://localhost/",
    "//evil.com",
    "about:blank",
    "http://localhost:0/",
    "http://localhost:99999/",
    "not an address",
  ];
  it.each(refused)("refuses %j with a sentence", (input) => {
    const r = checkPreviewUrl(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/\.$/);
  });
});

describe("the app's own address", () => {
  it("is never framed: same origin, or the same port under the other loopback name", () => {
    expect(checkPreviewUrl("http://localhost:5173/", "http://localhost:5173").ok).toBe(false);
    expect(checkPreviewUrl("127.0.0.1:5173", "http://localhost:5173").ok).toBe(false);
    const r = checkPreviewUrl("5173", "http://localhost:5173");
    expect(!r.ok && r.reason).toMatch(/this app itself/);
    expect(checkPreviewUrl("5174", "http://localhost:5173").ok).toBe(true);
    // A release build's own origin is not on localhost: every local port is fine.
    expect(checkPreviewUrl("5173", "http://tauri.localhost").ok).toBe(true);
  });

  it("defaults to this page's origin", () => {
    expect(checkPreviewUrl(window.location.origin).ok).toBe(false);
  });
});

describe("finding addresses in terminal output", () => {
  const table: [string, string, string[]][] = [
    ["vite", "  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\r\n", ["http://localhost:5173/"]],
    ["next", "   - Local:        http://localhost:3000\n", ["http://localhost:3000/"]],
    ["python", "Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...", []],
    ["127", "Local: http://127.0.0.1:3000/app.", ["http://127.0.0.1:3000/app"]],
    ["parens", "ready (http://localhost:4321/)", ["http://localhost:4321/"]],
    ["osc link target is not printed text", "\u001b]8;;http://localhost:6006\u0007Storybook\u001b]8;;\u0007 started", []],
    ["external", "Network: http://192.168.1.4:5173/  docs at https://vite.dev", []],
    ["tricky host", "see http://localhost.evil.com:5173/ and http://127.0.0.1@evil.com", []],
    ["two", "http://localhost:3000/ then http://localhost:3001/ then http://localhost:3000/", ["http://localhost:3000/", "http://localhost:3001/"]],
    ["none", "compiled successfully in 412 ms", []],
  ];
  it.each(table)("%s", (_name, text, urls) => {
    expect(detectLocalUrls(text)).toEqual(urls);
  });

  it("strips colours and only reads the end of a very long output", () => {
    expect(stripAnsi("\u001b[31mred\u001b[0m \u001b[1;4mbold\u001b[m")).toBe("red bold");
    const noise = "x".repeat(50_000);
    expect(detectLocalUrls(`http://localhost:1111/${noise}`)).toEqual([]);
    expect(detectLocalUrls(`${noise}\nLocal: http://localhost:2222/`)).toEqual(["http://localhost:2222/"]);
  });
});

describe("history", () => {
  it("goes back and forward, drops what was ahead, and is bounded", () => {
    let h = emptyHistory;
    expect(canBack(h)).toBe(false);
    h = visit(visit(visit(h, "a"), "b"), "c");
    expect(current(h)).toBe("c");
    h = back(back(h));
    expect(current(h)).toBe("a");
    expect(canForward(h)).toBe(true);
    h = forward(h);
    expect(current(h)).toBe("b");
    h = visit(h, "d");
    expect(h.entries).toEqual(["a", "b", "d"]);
    expect(canForward(h)).toBe(false);
    expect(visit(h, "d")).toBe(h);
    for (let i = 0; i < MAX_HISTORY + 10; i++) h = visit(h, `u${i}`);
    expect(h.entries).toHaveLength(MAX_HISTORY);
  });
});

describe("remembering addresses", () => {
  it("keeps the newest 50 threads", () => {
    for (let i = 0; i < 60; i++) rememberUrl(`t${i}`, `http://localhost:${3000 + i}/`);
    const ui = useSettingsStore.getState().settings?.ui;
    expect(rememberedFor(ui, "t59")).toBe("http://localhost:3059/");
    expect(rememberedFor(ui, "t10")).toBe("http://localhost:3010/");
    expect(rememberedFor(ui, "t9")).toBeNull();
    expect((ui as { preview: { recent: unknown[] } }).preview.recent).toHaveLength(MAX_REMEMBERED);
  });
});

describe("the panel", () => {
  it("explains itself without a thread", () => {
    renderPanel(<PreviewPanel threadId={null} />);
    expect(screen.getByText("No thread open")).toBeInTheDocument();
  });

  it("starts empty, suggests ports and opens the terminal drawer", async () => {
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    expect(screen.getByText(/Start your dev server in the terminal/)).toBeInTheDocument();
    for (const p of [3000, 5173, 8080, 4321, 8000]) expect(screen.getByRole("button", { name: `localhost:${p}` })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open terminal" }));
    expect((useSettingsStore.getState().settings?.ui as { layout: { terminalOpen: boolean } }).layout.terminalOpen).toBe(true);
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("frames a local address in a sandboxed iframe and remembers it for the thread", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "localhost:5173");
    const frame = await waitFor(() => {
      const f = document.querySelector("iframe");
      expect(f).not.toBeNull();
      return f as HTMLIFrameElement;
    });
    expect(frame).toHaveAttribute("src", "http://localhost:5173/");
    expect(frame.getAttribute("sandbox")?.split(" ").sort()).toEqual(["allow-forms", "allow-same-origin", "allow-scripts"]);
    expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:5173/", expect.objectContaining({ mode: "no-cors" }));
    unmount();

    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    expect(address()).toHaveValue("http://localhost:5173/");
    await waitFor(() => expect(document.querySelector("iframe")).toHaveAttribute("src", "http://localhost:5173/"));
  });

  it("starts afresh for another thread", async () => {
    rememberUrl("t-other", "http://localhost:3000/");
    const { rerender } = renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    expect(address()).toHaveValue("");
    rerender(<PreviewPanel threadId="t-other" />);
    expect(address()).toHaveValue("http://localhost:3000/");
  });

  it("refuses other addresses with a sentence and offers the system browser", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "http://localhost.evil.com/login");
    expect(await screen.findByText(/Only addresses on this computer/)).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole("button", { name: "Open in browser" }).find((b) => b.textContent?.includes("Open in browser")) as HTMLElement);
    expect(open).toHaveBeenCalledWith("http://localhost.evil.com/login", "_blank", "noopener,noreferrer");
  });

  it("refuses javascript: with no browser button", async () => {
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "javascript:alert(1)");
    expect(await screen.findByText(/Only addresses on this computer/)).toBeInTheDocument();
    expect(screen.queryByText("Open in browser", { selector: "button" })).not.toBeInTheDocument();
  });

  it("goes back and forward through its own history", async () => {
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "3000");
    await visitAddress(user, "3001");
    await waitFor(() => expect(document.querySelector("iframe")).toHaveAttribute("src", "http://localhost:3001/"));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(document.querySelector("iframe")).toHaveAttribute("src", "http://localhost:3000/"));
    expect(address()).toHaveValue("http://localhost:3000/");
    await user.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(document.querySelector("iframe")).toHaveAttribute("src", "http://localhost:3001/"));
  });

  it("reloads by making the frame again", async () => {
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "3000");
    const first = await waitFor(() => {
      const f = document.querySelector("iframe");
      expect(f).not.toBeNull();
      return f;
    });
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(document.querySelector("iframe")).not.toBe(first));
  });

  it("sizes the frame to the chosen screen and shows the size", async () => {
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "3000");
    await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
    await user.click(screen.getByRole("radio", { name: "Phone" }));
    expect(screen.getByTestId("preview-size")).toHaveTextContent("390 × 844");
    expect(document.querySelector("iframe")).toHaveStyle({ width: "390px", height: "844px" });
    await user.click(screen.getByRole("radio", { name: "Tablet" }));
    expect(screen.getByTestId("preview-size")).toHaveTextContent("768 × 1024");
    await user.click(screen.getByRole("radio", { name: "Fit" }));
    expect(document.querySelector("iframe")).toHaveClass("size-full");
  });

  it("offers an address a terminal of the thread printed", async () => {
    const user = userEvent.setup();
    const term = await call("terminal.open", { workspace: { kind: "thread", thread_id: SHOWCASE_THREAD_ID }, cols: 80, rows: 24, title: null, command: null });
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await call("terminal.write", { terminal_id: term.id, data: "echo Local: http://localhost:5199/\r" });
    const chip = await screen.findByRole("button", { name: "Detected: localhost:5199" });
    await user.click(chip);
    await waitFor(() => expect(document.querySelector("iframe")).toHaveAttribute("src", "http://localhost:5199/"));
  });

  it("finds an address a terminal printed before the panel opened", async () => {
    const term = await call("terminal.open", { workspace: { kind: "thread", thread_id: SHOWCASE_THREAD_ID }, cols: 80, rows: 24, title: null, command: null });
    await call("terminal.write", { terminal_id: term.id, data: "echo Local: http://127.0.0.1:3777/\r" });
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    expect(await screen.findByRole("button", { name: "Detected: 127.0.0.1:3777" })).toBeInTheDocument();
  });

  it("ignores terminals of other workspaces", async () => {
    const term = await call("terminal.open", { workspace: { kind: "thread", thread_id: "t-pagination" }, cols: 80, rows: 24, title: null, command: null });
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await call("terminal.write", { terminal_id: term.id, data: "echo http://localhost:5200/\r" });
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole("button", { name: /Detected/ })).not.toBeInTheDocument();
  });
});

describe("when nothing answers", () => {
  it("says so, retries by itself, and shows the page once it answers", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "5173");
    expect(await screen.findByText("Nothing is answering on that address yet")).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
    fetchMock.mockResolvedValue(new Response(null));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(document.querySelector("iframe")).toHaveAttribute("src", "http://localhost:5173/"));
  });

  it("looks again every 2 seconds for a minute, then waits for Retry", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useReachability("http://localhost:5173/"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toBe("down");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_EVERY_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValue(new Response(null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_EVERY_MS);
    });
    expect(result.current.state).toBe("up");
    const n = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_EVERY_MS * 5);
    });
    expect(fetchMock).toHaveBeenCalledTimes(n);
  });

  it("gives up after a minute", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useReachability("http://localhost:5173/"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_FOR_MS + 5000);
    });
    expect(result.current).toMatchObject({ state: "down", giveUp: true });
    const n = fetchMock.mock.calls.length;
    expect(n).toBeLessThanOrEqual(RETRY_FOR_MS / RETRY_EVERY_MS + 1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(n);
    act(() => result.current.retry());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(n + 1);
  });
});

describe("commands", () => {
  it("registers open address and reload for a thread, and they reach the panel", async () => {
    expect(getCommands().some((c) => c.id === "preview.openAddress")).toBe(false);
    window.location.hash = `#/t/${SHOWCASE_THREAD_ID}`;
    const titles = getCommands().map((c) => c.title);
    expect(titles).toContain("Preview: open address…");
    expect(titles).not.toContain("Preview: reload");
    rememberUrl(SHOWCASE_THREAD_ID, "http://localhost:3000/");
    expect(getCommands().map((c) => c.title)).toContain("Preview: reload");

    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    const first = await waitFor(() => {
      const f = document.querySelector("iframe");
      expect(f).not.toBeNull();
      return f;
    });
    act(() => {
      runCommand("preview.reload");
    });
    await waitFor(() => expect(document.querySelector("iframe")).not.toBe(first));
    expect(usePreviewBus.getState().reloadNonce).toBeGreaterThan(0);
    act(() => {
      runCommand("preview.openAddress");
    });
    await waitFor(() => expect(address()).toHaveFocus());
    fireEvent.keyDown(address(), { key: "Escape" });
  });
});

describe("picking an element", () => {
  const DOOR = "http://127.0.0.1:40123";
  const element = {
    page: "/cart?x=1",
    title: "Shop",
    selector: "ul.cart > li:nth-of-type(2) > button.remove",
    tag: "button",
    text: "Remove",
    html: '<button class="remove">Remove</button>',
    attributes: { "aria-label": "Remove socks", "on click": "junk" },
    styles: { color: "rgb(255, 0, 0)" },
    rect: { x: 312.4, y: 208, width: 84, height: 32 },
    viewport: { width: 1280, height: 720 },
    component: { name: "CartItem", file: "src/CartItem.jsx", line: 14 },
  };

  async function open() {
    // The engine's door onto the dev server is another origin than the page's own.
    vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: { url: string }) =>
      method === "preview.open"
        ? Promise.resolve({ url: DOOR + new URL(params.url).pathname, origin: DOOR })
        : Promise.reject(new Error(`unexpected ${method}`))) as never);
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "localhost:5173/cart");
    const frame = (await screen.findByTitle("Preview of localhost:5173/cart")) as HTMLIFrameElement;
    expect(frame.src).toBe(`${DOOR}/cart`);
    const sent = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const say = (data: unknown, origin = DOOR, source: Window | null = frame.contentWindow) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
      });
    return { user, frame, sent, say };
  }
  const pickButton = () => screen.getByRole("button", { name: /^(Pick an element|Stop picking)/ });

  it("waits for the page's picker, then a click starts it and the picked element joins the message", async () => {
    const { resetComposerStore, getDraft } = await import("@/features/composer/draftStore");
    resetComposerStore();
    const { user, sent, say } = await open();
    expect(pickButton()).toBeDisabled();
    say({ source: "promptly-picker", event: "ready" });
    await waitFor(() => expect(pickButton()).toBeEnabled());

    await user.click(pickButton());
    expect(sent).toHaveBeenLastCalledWith({ source: "promptly-picker", command: "start" }, DOOR);
    expect(pickButton()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Click an element in the page/)).toBeInTheDocument();

    say({ source: "promptly-picker", event: "picked", element });
    await waitFor(() => expect(getDraft(SHOWCASE_THREAD_ID).elements).toHaveLength(1));
    const got = getDraft(SHOWCASE_THREAD_ID).elements![0]!;
    expect(got.url).toBe("http://localhost:5173/cart?x=1");
    expect(got.rect).toEqual({ x: 312, y: 208, width: 84, height: 32 });
    expect(got.attributes).toEqual({ "aria-label": "Remove socks" });
    expect(got.component).toEqual({ name: "CartItem", file: "src/CartItem.jsx", line: 14 });
    expect(pickButton()).toHaveAttribute("aria-pressed", "false");
    expect(sent).toHaveBeenLastCalledWith({ source: "promptly-picker", command: "stop" }, DOOR);
  });

  it("takes no word from another origin or another window, nor an element that is not one", async () => {
    const { resetComposerStore, getDraft } = await import("@/features/composer/draftStore");
    resetComposerStore();
    const { say } = await open();
    say({ source: "promptly-picker", event: "ready" }, "http://localhost:5173");
    say({ source: "promptly-picker", event: "ready" }, DOOR, window);
    say({ source: "someone-else", event: "ready" });
    expect(pickButton()).toBeDisabled();
    say({ source: "promptly-picker", event: "ready" });
    await waitFor(() => expect(pickButton()).toBeEnabled());
    say({ source: "promptly-picker", event: "picked", element }, "http://evil.test");
    say({ source: "promptly-picker", event: "picked", element: { ...element, tag: "<script>" } });
    say({ source: "promptly-picker", event: "picked", element: "button" });
    expect(getDraft(SHOWCASE_THREAD_ID).elements ?? []).toHaveLength(0);
  });

  it("Esc, in the app or in the page, stops picking", async () => {
    const { user, say } = await open();
    say({ source: "promptly-picker", event: "ready" });
    await waitFor(() => expect(pickButton()).toBeEnabled());
    await user.click(pickButton());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(pickButton()).toHaveAttribute("aria-pressed", "false");
    await user.click(pickButton());
    say({ source: "promptly-picker", event: "cancelled" });
    expect(pickButton()).toHaveAttribute("aria-pressed", "false");
  });

  it("cannot pick in a page framed without the engine's door", async () => {
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "localhost:5173");
    await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
    expect(screen.getByRole("button", { name: /^Picking an element needs/ })).toBeDisabled();
  });
});

describe("what an agent asks of the preview", () => {
  const DOOR = "http://127.0.0.1:40123";
  const answers: { request_id: string; ok: boolean; text: string }[] = [];

  async function open() {
    answers.length = 0;
    vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: Record<string, unknown>) => {
      if (method === "preview.open") return Promise.resolve({ url: DOOR + new URL(params.url as string).pathname, origin: DOOR });
      if (method === "preview.answer") {
        answers.push(params as never);
        return Promise.resolve({});
      }
      return Promise.reject(new Error(`unexpected ${method}`));
    }) as never);
    const { onPreviewCommand } = await import("./agent");
    usePreviewBus.setState({ agent: [] });
    window.location.hash = `#/t/${SHOWCASE_THREAD_ID}`;
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    const frame = () => document.querySelector("iframe") as HTMLIFrameElement | null;
    const say = (data: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data, origin: DOOR, source: frame()!.contentWindow }));
      });
    const ask = (request_id: string, command: Record<string, unknown>) =>
      act(() => onPreviewCommand({ thread_id: SHOWCASE_THREAD_ID, request_id, command } as never));
    return { frame, say, ask };
  }

  it("opens an address, waits for the page, and answers with what the page holds", async () => {
    const { frame, say, ask } = await open();
    ask("r1", { op: "open", url: "http://localhost:5173/cart" });
    await waitFor(() => expect(frame()?.src).toBe(`${DOOR}/cart`));
    const sent = vi.spyOn(frame()!.contentWindow!, "postMessage").mockImplementation(() => {});
    const asked = () => sent.mock.calls.some((c) => (c[0] as { command?: string }).command === "drive");
    // Said until it is heard: on a busy computer the first can come before the panel listens.
    await waitFor(
      () => {
        if (!asked()) say({ source: "promptly-picker", event: "ready", page: "/cart" });
        expect(asked()).toBe(true);
      },
      { timeout: 4000 },
    );
    const drive = sent.mock.calls.map((c) => c[0] as { command?: string; id?: string; op?: string }).find((m) => m.command === "drive")!;
    expect(drive.op).toBe("snapshot");
    say({ source: "promptly-picker", event: "drove", id: drive.id, ok: true, text: "Page: {origin}/cart\nTitle: Shop" });
    await waitFor(() => expect(answers).toHaveLength(1));
    // The page knows only the door's address; the agent is told the dev server's.
    expect(answers[0]).toEqual({ request_id: "r1", ok: true, text: "Page: http://localhost:5173/cart\nTitle: Shop" });
    expect(await screen.findByRole("status")).toHaveTextContent("The agent opened http://localhost:5173/cart");
  });

  it("refuses an address that is not on this computer, and anything before a page is open", async () => {
    const { ask } = await open();
    ask("r2", { op: "click", target: "3" });
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toMatchObject({ request_id: "r2", ok: false });
    expect(answers[0]!.text).toMatch(/Use preview_open/);
    ask("r3", { op: "open", url: "https://example.com/" });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(answers[1]).toMatchObject({ request_id: "r3", ok: false });
    expect(answers[1]!.text).toMatch(/Only addresses on this computer/);
  });

  it("does what is asked for a thread that is not on screen out of sight, and shows it when the person comes", async () => {
    const { frame } = await open();
    const { onPreviewCommand } = await import("./agent");
    setLayout({ rightOpen: false, rightTab: "files" });
    renderPanel(<BehindPreviews />);
    act(() => onPreviewCommand({ thread_id: "t-other", request_id: "r4", browser: false, command: { op: "open", url: "http://localhost:5173/", size: null } }));
    // The person stays where they are.
    expect(getLayout()).toMatchObject({ rightOpen: false });
    const behind = await waitFor(() => {
      const f = screen.getByTestId("behind-preview").querySelector("iframe");
      expect(f?.src).toBe(`${DOOR}/`);
      return f!;
    });
    expect(frame()).not.toBeNull();
    const sent = vi.spyOn(behind.contentWindow!, "postMessage").mockImplementation(() => {});
    const say = (data: unknown) => act(() => void window.dispatchEvent(new MessageEvent("message", { data, origin: DOOR, source: behind.contentWindow })));
    const drive = () => sent.mock.calls.map((c) => c[0] as { command?: string; id?: string }).find((m) => m.command === "drive");
    // Said until it is heard: on a busy computer the first can come before the panel listens.
    await waitFor(
      () => {
        if (!drive()) say({ source: "promptly-picker", event: "ready", page: "/" });
        expect(drive()).toBeDefined();
      },
      { timeout: 4000 },
    );
    say({ source: "promptly-picker", event: "drove", id: drive()!.id, ok: true, text: "Page: {origin}/" });
    await waitFor(() => expect(answers).toEqual([{ request_id: "r4", ok: true, text: "Page: http://localhost:5173/" }]));
    // Coming to that thread brings its preview up; the request is not done a second time.
    act(() => {
      window.location.hash = "#/t/t-other";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(getLayout()).toMatchObject({ rightOpen: true, rightTab: "preview" }));
    expect(screen.queryByTestId("behind-preview")).toBeNull();
    renderPanel(<PreviewPanel threadId="t-other" />);
    await new Promise((r) => setTimeout(r, 100));
    expect(answers).toHaveLength(1);
    act(() => usePreviewBus.setState({ behind: [] }));
  });
});

describe("the app's browser window", () => {
  const shell = () => {
    const browser = {
      open: vi.fn((url: string) => Promise.resolve(`Page: ${url}`)),
      drive: vi.fn((op: string) => (op === "type" ? Promise.reject("That is a password field.") : Promise.resolve(`did ${op}`))),
      state: vi.fn(),
      show: vi.fn(() => Promise.resolve(true)),
    };
    Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { browser } });
    return browser;
  };
  afterEach(() => {
    delete (window as unknown as { __PP_SHELL__?: unknown }).__PP_SHELL__;
  });

  it("knows an address on the web from one on this computer", () => {
    expect(webAddress("example.com")).toBe("https://example.com/");
    expect(webAddress("docs.example.com/a?b=1")).toBe("https://docs.example.com/a?b=1");
    expect(webAddress("http://example.com/x")).toBe("http://example.com/x");
    for (const not of ["", "5173", "localhost:5173", "http://127.0.0.1:3000/", "javascript:alert(1)", "file:///c:/x", "two words.com", "https://user:pw@example.com/"]) {
      expect(webAddress(not), not).toBeNull();
    }
  });

  it("opens a web address typed in the panel in the browser window, and says where it went", async () => {
    const browser = shell();
    const user = userEvent.setup();
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    await visitAddress(user, "example.com/docs");
    await waitFor(() => expect(browser.open).toHaveBeenCalledWith("https://example.com/docs"));
    expect(await screen.findByText(/is open in the app's browser window/)).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.queryByText(/Only addresses on this computer/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show the browser" }));
    expect(browser.show).toHaveBeenCalled();
  });

  it("does what an agent asks there whichever thread is on screen, and passes on the shell's refusal", async () => {
    const browser = shell();
    const answers: { request_id: string; ok: boolean; text: string }[] = [];
    vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: Record<string, unknown>) => {
      if (method === "preview.answer") answers.push(params as never);
      return Promise.resolve({});
    }) as never);
    const { onPreviewCommand } = await import("./agent");
    usePreviewBus.setState({ agent: [] });
    onPreviewCommand({ thread_id: "t-a-helper", request_id: "b1", browser: true, command: { op: "open", size: null, url: "https://example.com/" } });
    onPreviewCommand({ thread_id: "t-a-helper", request_id: "b2", browser: true, command: { op: "back" } });
    onPreviewCommand({ thread_id: "t-a-helper", request_id: "b3", browser: true, command: { op: "type", target: "2", text: "x", submit: false } });
    await waitFor(() => expect(answers).toHaveLength(3));
    expect(answers.find((a) => a.request_id === "b1")).toEqual({ request_id: "b1", ok: true, text: "Page: https://example.com/" });
    expect(answers.find((a) => a.request_id === "b2")).toEqual({ request_id: "b2", ok: true, text: "did back" });
    expect(answers.find((a) => a.request_id === "b3")).toEqual({ request_id: "b3", ok: false, text: "That is a password field." });
    expect(browser.drive).toHaveBeenCalledWith("type", { target: "2", text: "x", submit: false });
    // Nothing of it is the preview panel's.
    expect(usePreviewBus.getState().agent).toHaveLength(0);
  });

  it("says nothing where there is no desktop app, so the engine can tell the agent", async () => {
    const answered = vi.spyOn(env.engine, "call");
    const { onPreviewCommand } = await import("./agent");
    onPreviewCommand({ thread_id: "t", request_id: "b9", browser: true, command: { op: "snapshot" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(answered).not.toHaveBeenCalledWith("preview.answer", expect.anything(), expect.anything());
    expect(answered.mock.calls.some((c) => c[0] === "preview.answer")).toBe(false);
  });
});

describe("a link to an app on this computer", () => {
  it("opens in the preview of the chat on screen, and in the browser with Ctrl held or for any other address", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    render(<Markdown>{"Running at **http://127.0.0.1:8391**, see [the docs](https://example.com/docs). Or `http://127.0.0.1:8392`, with `throwaway-pass`."}</Markdown>);
    expect(screen.getByRole("link", { name: "http://127.0.0.1:8392" })).toHaveAttribute("href", "http://127.0.0.1:8392");
    expect(screen.queryByRole("link", { name: "throwaway-pass" })).toBeNull();
    const local = screen.getByRole("link", { name: "http://127.0.0.1:8391" });
    // No chat on screen: there is no preview to show it in.
    window.location.hash = "#/settings";
    fireEvent.click(local);
    expect(opened).toHaveBeenCalledTimes(1);
    window.location.hash = `#/t/${SHOWCASE_THREAD_ID}`;
    setLayout({ rightOpen: false, rightTab: "files" });
    fireEvent.click(local);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(usePreviewBus.getState().open).toEqual({ threadId: SHOWCASE_THREAD_ID, url: "http://127.0.0.1:8391" });
    expect(getLayout()).toMatchObject({ rightOpen: true, rightTab: "preview" });
    fireEvent.click(local, { ctrlKey: true });
    fireEvent.click(screen.getByRole("link", { name: "the docs" }));
    expect(opened.mock.calls.map((c) => c[0])).toEqual(["http://127.0.0.1:8391", "http://127.0.0.1:8391", "https://example.com/docs"]);
    usePreviewBus.setState({ open: null });
  });
});

describe("what the agent's picture of the preview is", () => {
  const DOOR = "http://127.0.0.1:40123";
  async function openWith(capture: (...a: number[]) => Promise<string>) {
    Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { capture } });
    const answers: { request_id: string; ok: boolean; text: string }[] = [];
    vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: Record<string, unknown>) => {
      if (method === "preview.open") return Promise.resolve({ url: `${DOOR}/`, origin: DOOR });
      if (method === "preview.answer") answers.push(params as never);
      return Promise.resolve({});
    }) as never);
    const { onPreviewCommand } = await import("./agent");
    usePreviewBus.setState({ agent: [], behind: [] });
    window.location.hash = `#/t/${SHOWCASE_THREAD_ID}`;
    rememberUrl(SHOWCASE_THREAD_ID, "http://localhost:5173/");
    renderPanel(<PreviewPanel threadId={SHOWCASE_THREAD_ID} />);
    const frame = await waitFor(() => {
      const f = document.querySelector("iframe");
      expect(f).not.toBeNull();
      return f!;
    });
    // The page is shown at half its size, 100 from the left and 50 from the top.
    Object.defineProperty(frame, "offsetWidth", { value: 800 });
    Object.defineProperty(frame, "clientWidth", { value: 800 });
    Object.defineProperty(frame, "clientHeight", { value: 600 });
    frame.getBoundingClientRect = () => new DOMRect(100, 50, 400, 300);
    frame.parentElement!.getBoundingClientRect = () => new DOMRect(100, 50, 400, 300);
    const sent = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const say = (data: unknown) => act(() => void window.dispatchEvent(new MessageEvent("message", { data, origin: DOOR, source: frame.contentWindow })));
    say({ source: "promptly-picker", event: "ready", page: "/" });
    const drives = () => sent.mock.calls.map((c) => c[0] as { command?: string; id?: string; op?: string; args?: unknown }).filter((m) => m.command === "drive");
    const ask = (request_id: string, target: string | null) =>
      act(() => onPreviewCommand({ thread_id: SHOWCASE_THREAD_ID, request_id, browser: false, command: { op: "screenshot", target } }));
    return { answers, say, drives, ask };
  }
  afterEach(() => {
    delete (window as { __PP_SHELL__?: unknown }).__PP_SHELL__;
  });

  it("is that part of the window, sharp although the page is shown shrunk", async () => {
    const capture = vi.fn(() => Promise.resolve("data:image/jpeg;base64,AAAA"));
    const { answers, say, drives, ask } = await openWith(capture);
    ask("s-1", null);
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toEqual({ request_id: "s-1", ok: true, text: "data:image/jpeg;base64,AAAA" });
    expect(capture).toHaveBeenLastCalledWith(100, 50, 400, 300, 2);
    ask("s-2", "7");
    await waitFor(() => expect(drives()).toHaveLength(1));
    expect(drives()[0]).toMatchObject({ op: "place", args: { target: "7" } });
    say({ source: "promptly-picker", event: "drove", id: drives()[0]!.id, ok: true, text: '{"x":20,"y":40,"width":200,"height":100}' });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(capture).toHaveBeenLastCalledWith(110, 70, 100, 50, 4);
  });

  it("is drawn by the page itself when the window's picture fails", async () => {
    const { answers, say, drives, ask } = await openWith(() => Promise.reject("no"));
    ask("s-3", null);
    await waitFor(() => expect(drives()).toHaveLength(1));
    expect(drives()[0]).toMatchObject({ op: "screenshot", args: {} });
    say({ source: "promptly-picker", event: "drove", id: drives()[0]!.id, ok: true, text: "data:image/jpeg;base64,BBBB" });
    await waitFor(() => expect(answers[0]?.text).toBe("data:image/jpeg;base64,BBBB"));
  });
});
