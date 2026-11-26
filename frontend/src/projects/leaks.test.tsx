// @vitest-environment jsdom
/**
 * Nothing on the project pages is kept longer than it is needed: live output
 * of commands that ended, uploads of files taken away, the small pictures on
 * messages, drafts of answered decisions, and a prompt is not drawn again for
 * events that are not about it.
 */
import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { projectsApi, type Ask, type Attachment, type Step, type Turn } from "@/api/projects";

import { holdThumb, thumbsHeld, useAttachments } from "./attach";
import { useSettled } from "./AgentPage";
import { DecisionBar } from "./decisions";
import { NO_AGENT, reduceAgent, type StreamEvent } from "./stream";
import { TurnView } from "./work";
import * as workWords from "./workWords";

vi.mock("./workWords", async (real) => {
  const actual = await real<typeof import("./workWords")>();
  return { ...actual, activity: vi.fn(actual.activity) };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;
const mounted: [Root, HTMLDivElement][] = [];
function mount(el: ReactElement): { box: HTMLDivElement; root: Root } {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  act(() => root.render(el));
  mounted.push([root, box]);
  return { box, root };
}
afterEach(() => {
  for (const [root, box] of mounted.splice(0)) {
    act(() => root.unmount());
    box.remove();
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });

describe("an agent's live output", () => {
  it("is let go of once its command's answer is stored, and only what is still going is kept on a reconnect", () => {
    const feed = (events: StreamEvent[], from = NO_AGENT) => events.reduce(reduceAgent, from);
    let w = feed([{ ev: "hello", who: null, job: null, live: null }, { ev: "out", request_id: "r1", d: "a\n" }, { ev: "out", request_id: "r2", d: "b\n" }]);
    w = feed([{ ev: "step", step: step(1, "tool", { name: "run_command" }, "r1") }, { ev: "step", step: step(2, "result", { ok: true }, "r1") }], w);
    expect(w.output).toEqual({ r2: "b\n" });
    w = feed([{ ev: "out", request_id: "r1", d: "late\n" }, { ev: "hello", who: null, job: null, live: { request_id: "r3", out: "c\n", text: "" } }], w);
    expect(w.output).toEqual({ r2: "b\n", r3: "c\n" });
    // Newer steps go on the end, an older one in its place.
    w = feed([{ ev: "step", step: step(4, "note", {}) }, { ev: "step", step: step(3, "note", {}) }], w);
    expect(w.steps.map((s) => s.seq)).toEqual([1, 2, 3, 4]);
  });
});

describe("files on the message being written", () => {
  function Box({ api }: { api: (a: ReturnType<typeof useAttachments>) => void }) {
    const a = useAttachments("p1");
    api(a);
    return <span data-testid="n">{a.items.length}</span>;
  }

  it("stops a file's upload when it is taken away, and forgets one that arrives all the same", async () => {
    const signals: AbortSignal[] = [];
    const arrive: ((a: Attachment) => void)[] = [];
    vi.spyOn(projectsApi, "attach").mockImplementation((_p, _f, signal) => {
      signals.push(signal as AbortSignal);
      return new Promise<Attachment>((resolve) => arrive.push(resolve));
    });
    const removed = vi.spyOn(projectsApi, "removeAttachment").mockResolvedValue(undefined);
    let hook: ReturnType<typeof useAttachments> | null = null;
    const items = () => (hook as ReturnType<typeof useAttachments> | null)?.items ?? [];
    mount(<Box api={(a) => (hook = a)} />);
    act(() => hook?.add([new File(["x"], "a.txt"), new File(["y"], "b.txt")]));
    expect(signals.length).toBe(2);
    expect(items().map((i) => i.state)).toEqual(["sending", "sending"]);
    act(() => hook?.remove(hook.items[0].key));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    // The upload had got there anyway: Promptly is told to forget it.
    await act(async () => arrive[0]({ id: "att-a", name: "a.txt" } as Attachment));
    await settle();
    expect(removed).toHaveBeenCalledWith("att-a");
    // The other one arrives and is kept.
    await act(async () => arrive[1]({ id: "att-b", name: "b.txt" } as Attachment));
    await settle();
    expect(items().map((i) => [i.state, i.file?.id])).toEqual([["ready", "att-b"]]);
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("stops every upload still going when the page goes", () => {
    const signals: AbortSignal[] = [];
    vi.spyOn(projectsApi, "attach").mockImplementation((_p, _f, signal) => {
      signals.push(signal as AbortSignal);
      return new Promise<Attachment>(() => undefined);
    });
    let hook: ReturnType<typeof useAttachments> | null = null;
    const { root } = mount(<Box api={(a) => (hook = a)} />);
    act(() => hook?.add([new File(["x"], "a.txt")]));
    act(() => root.unmount());
    mounted.pop();
    expect(signals[0].aborted).toBe(true);
  });
});

describe("the small pictures on messages", () => {
  it("are fetched once per attachment however many places draw one, and let go of with the last", async () => {
    const made = vi.fn(() => "blob:thumb");
    const revoked = vi.fn();
    Object.assign(URL, { createObjectURL: made, revokeObjectURL: revoked });
    const fetchBlob = vi.fn(async () => new Blob(["x"]));
    const seen: (string | null)[] = [];
    const a = holdThumb("att-1", (u) => seen.push(u), fetchBlob);
    const b = holdThumb("att-1", (u) => seen.push(u), fetchBlob);
    await settle();
    expect(fetchBlob).toHaveBeenCalledTimes(1);
    expect(made).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["blob:thumb", "blob:thumb"]);
    a();
    expect(revoked).not.toHaveBeenCalled();
    b();
    expect(revoked).toHaveBeenCalledWith("blob:thumb");
    expect(thumbsHeld()).toBe(0);
    // Let go of before it arrived: nothing is made at all.
    const c = holdThumb("att-2", noop, fetchBlob);
    c();
    await settle();
    expect(made).toHaveBeenCalledTimes(1);
  });

  it("asks for the small copy, never the whole file", async () => {
    const blob = vi.spyOn(projectsApi, "attachmentBlob").mockResolvedValue(new Blob(["x"]));
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: noop });
    const release = holdThumb("att-3", noop);
    await settle();
    expect(blob).toHaveBeenCalledWith("att-3", 96);
    release();
  });
});

describe("drawing the conversation", () => {
  const TURN: Turn = {
    id: "t1",
    thread_id: "th1",
    seq: 1,
    prompt: "Make x two",
    status: "done",
    pause_reason: null,
    model: { provider_id: "pr", model_id: "m" },
    check_command: null,
    has_checkpoint: true,
    rewound: false,
    summary: null,
    created_at: null,
    finished_at: null,
  };
  const STEPS = [step(1, "model", { text: "**Done.**", calls: [] })];
  const OUTPUT = {};

  it("does not draw a prompt again when nothing it shows has changed", () => {
    const rows = vi.mocked(workWords.activity);
    rows.mockClear();
    let bump: () => void = noop;
    let swap: () => void = noop;
    function Page() {
      const [n, setN] = useState(0);
      const [steps, setSteps] = useState(STEPS);
      bump = () => setN(n + 1);
      swap = () => setSteps([...steps, step(2, "model", { text: "More.", calls: [] })]);
      return (
        <div data-n={n}>
          <TurnView turn={TURN} steps={steps} output={OUTPUT} writing={undefined} gate={null} online computerName="PC" budgetMicros={0} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />
        </div>
      );
    }
    mount(<Page />);
    expect(rows).toHaveBeenCalledTimes(1);
    act(() => bump());
    act(() => bump());
    expect(rows).toHaveBeenCalledTimes(1);
    act(() => swap());
    expect(rows).toHaveBeenCalledTimes(2);
  });
});

describe("decisions", () => {
  const ask = (n: number, over: Partial<Ask> = {}): Ask =>
    ({
      id: `a${n}`,
      n,
      turn_id: "t1",
      title: `Question ${n}`,
      question: "Which?",
      options: [
        { label: "One", leads_to: "" },
        { label: "Two", leads_to: "" },
      ],
      recommended: 0,
      allow_other: true,
      blocks: { everything: false, work: "" },
      meanwhile: "",
      status: "open",
      answer: null,
      ...over,
    }) as Ask;

  it("drop the draft of one that was answered elsewhere", () => {
    let set: (asks: Ask[]) => void = noop;
    function Bar() {
      const [asks, setAsks] = useState([ask(1), ask(2)]);
      set = setAsks;
      return <DecisionBar asks={asks} onAnswer={noop} />;
    }
    const { box } = mount(<Bar />);
    const options = () => Array.from(box.querySelectorAll('[data-testid="decision-option"]'));
    act(() => options()[1].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    // Answered on another device: it leaves the bar, and so does its draft.
    act(() => set([ask(1, { status: "answered" }), ask(2)]));
    // Asked again (the same decision opened once more): it starts with no choice made.
    act(() => set([ask(1), ask(2)]));
    const first = box.querySelector('[aria-label="Previous decision"]');
    if (first && !(first as HTMLButtonElement).disabled) act(() => first.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(options().some((o) => o.getAttribute("aria-pressed") === "true")).toBe(false);
  });
});

describe("asking again what an agent changed", () => {
  it("waits for its steps to go quiet", () => {
    vi.useFakeTimers();
    const seen: number[] = [];
    let set: (n: number) => void = noop;
    function Watch() {
      const [n, setN] = useState(0);
      set = setN;
      const settled = useSettled(n, 1500);
      seen.push(settled);
      return null;
    }
    mount(<Watch />);
    act(() => set(1));
    act(() => vi.advanceTimersByTime(500));
    act(() => set(2));
    act(() => vi.advanceTimersByTime(500));
    act(() => set(3));
    expect(seen[seen.length - 1]).toBe(0);
    act(() => vi.advanceTimersByTime(1500));
    expect(seen[seen.length - 1]).toBe(3);
    expect(new Set(seen)).toEqual(new Set([0, 3]));
  });
});
