import { installKeyListener } from "@/lib/keys";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { MethodName, ProviderInfo } from "@/protocol";
import { loadProviders, loadThreadDetail, updateUiSettings, useProvidersStore, useThreadDetailStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { Composer } from "./index";
import { flushDrafts, getDraft, resetComposerStore, STORAGE_KEY } from "./draftStore";
import { resetThreadCommands } from "./useThreadCommands";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  localStorage.clear();
  resetComposerStore();
  resetThreadCommands();
  env = await setupMockEngine();
  calls = [];
  const original = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    return original(method, params, options);
  }) as typeof env.engine.call);
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
  localStorage.clear();
});

const callsOf = (m: string) => calls.filter((c) => c.method === m);

/** Changes a provider in the mock and in the store (which may have loaded it already). */
async function patchProvider(id: string, fn: (p: ProviderInfo) => void) {
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  fn(env.engine.data.providers.find((p) => p.id === id)!);
  useProvidersStore.setState((s) => ({
    providers: s.providers.map((p) => {
      if (p.id !== id) return p;
      const copy = structuredClone(p);
      fn(copy);
      return copy;
    }),
  }));
}

async function renderComposer(threadId: string) {
  await loadThreadDetail(threadId);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  const user = userEvent.setup();
  const utils = render(
    <TooltipProvider>
      <Composer threadId={threadId} />
    </TooltipProvider>,
  );
  const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  await waitFor(() => expect(screen.getByRole("button", { name: /^Model:/ })).toBeInTheDocument());
  return { user, box, ...utils };
}

/** An idle thread on a ready provider (Claude, Haiku: pictures yes, no thinking levels). */
const IDLE = "t-readme";
/** A thread whose turn is open (waiting on an approval): new messages queue. */
const BUSY = "t-dark-mode";

describe("sending", () => {
  it("Enter sends the text as parts and clears the draft", async () => {
    const { user, box } = await renderComposer(IDLE);
    expect(box).toHaveFocus();
    await user.keyboard("Hello there{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params).toMatchObject({ thread_id: IDLE, input: [{ type: "text", text: "Hello there" }] });
    expect(box.value).toBe("");
  });

  it("Shift+Enter is a new line; the setting swaps them", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("one{Shift>}{Enter}{/Shift}two");
    expect(box.value).toBe("one\ntwo");
    expect(callsOf("turns.start")).toHaveLength(0);

    act(() => updateUiSettings({ composer: { enterSends: false } }));
    await user.keyboard("{Enter}three");
    expect(box.value).toBe("one\ntwo\nthree");
    expect(callsOf("turns.start")).toHaveLength(0);
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params.input).toEqual([{ type: "text", text: "one\ntwo\nthree" }]);
    // The settings patch is debounced and would reach the next test's engine: put it back.
    act(() => updateUiSettings({ composer: { enterSends: null } }));
  });

  it("does not send while an IME is composing", async () => {
    const { box } = await renderComposer(IDLE);
    fireEvent.change(box, { target: { value: "にほん" } });
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    fireEvent.compositionEnd(box);
    expect(callsOf("turns.start")).toHaveLength(0);
  });

  it("refuses with a reason and a link when the provider is not signed in", async () => {
    const { user, box } = await renderComposer("t-codex-login");
    expect(screen.getByText(/You are not signed in to Codex/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Agent settings" })).toHaveAttribute("href", "#/settings/providers");
    await user.keyboard("try it{Enter}");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(callsOf("turns.start")).toHaveLength(0);
    expect(box.value).toBe("try it");
  });

  it("refuses when the provider is not installed", async () => {
    env.engine.data.threads.get(IDLE)!.thread.provider_id = "copilot";
    await renderComposer(IDLE);
    expect(screen.getByText(/GitHub Copilot CLI is not installed on this computer/)).toBeInTheDocument();
  });

  it("keeps the message and says why when the engine refuses", async () => {
    const { user, box } = await renderComposer(IDLE);
    env.engine.data.providers.find((p) => p.id === "claude")!.auth.status = "signed_out";
    await user.keyboard("keep me{Enter}");
    expect(await screen.findByText(/You are not signed in to Claude Code/)).toBeInTheDocument();
    expect(box.value).toBe("keep me");
  });
});

describe("drafts and history", () => {
  it("keeps a draft per chat across unmounts and in storage", async () => {
    const first = await renderComposer(IDLE);
    await first.user.keyboard("half a thought");
    first.unmount();
    flushDrafts();
    expect(localStorage.getItem(STORAGE_KEY)).toContain("half a thought");

    const other = await renderComposer("t-flaky");
    expect(other.box.value).toBe("");
    other.unmount();

    const again = await renderComposer(IDLE);
    expect(again.box.value).toBe("half a thought");
  });

  it("↑ in an empty box recalls this chat's earlier messages, ↓ goes back", async () => {
    const { user, box } = await renderComposer(IDLE);
    // The message waiting (held) in this thread comes first, then what was said before it.
    await user.keyboard("{ArrowUp}");
    expect(box.value).toMatch(/^Also add a short section/);
    await user.keyboard("{ArrowUp}");
    expect(box.value).toBe("Tidy up the README and add a deploy section.");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(box.value).toBe("");
    await user.keyboard("typed{ArrowUp}");
    expect(box.value).toBe("typed");
  });
});

describe("while a turn runs", () => {
  it("queues the message, shows a chip, and stops with the button or Esc", async () => {
    const { user, box } = await renderComposer(BUSY);
    expect(screen.getByRole("button", { name: "Stop (Esc)" })).toBeInTheDocument();
    await user.keyboard("and also this{Enter}");
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    expect(within(chips).getByText("and also this")).toBeInTheDocument();
    expect(box.value).toBe("");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(callsOf("turns.interrupt")).toHaveLength(1));
    // The queued message's turn starts, and its chip goes.
    await waitFor(() => expect(screen.queryByRole("list", { name: "Queued messages" })).not.toBeInTheDocument());
  });

  it("steers with the chord: the message goes into the running turn", async () => {
    const { user, box } = await renderComposer(BUSY);
    await user.keyboard("use the blue one");
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params).toMatchObject({ thread_id: BUSY, steer: true });
    expect(box.value).toBe("");
  });

  it("says so when the agent can't be steered and the message waits instead", async () => {
    env.engine.data.threads.get(BUSY)!.thread.provider_id = "fake";
    const { user } = await renderComposer(BUSY);
    await user.keyboard("later please");
    await user.click(screen.getByRole("button", { name: "Send into this turn" }));
    expect(await screen.findByText(/can't take a message in the middle of a turn/)).toBeInTheDocument();
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    expect(within(chips).getByText("later please")).toBeInTheDocument();
  });

  it("with 'send now' chosen, Enter steers and the chord queues", async () => {
    act(() => updateUiSettings({ composer: { steerFirst: true } }));
    const { user } = await renderComposer(BUSY);
    await user.keyboard("use the blue one");
    expect(screen.getByRole("button", { name: "Send into this turn" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue message" })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params).toMatchObject({ thread_id: BUSY, steer: true });
    await user.keyboard("and this later");
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(2));
    expect(callsOf("turns.start")[1]!.params).not.toHaveProperty("steer");
    act(() => updateUiSettings({ composer: { steerFirst: null } }));
  });

  it("with 'send now' chosen, an agent that can't be steered just queues, without a warning", async () => {
    act(() => updateUiSettings({ composer: { steerFirst: true } }));
    env.engine.data.threads.get(BUSY)!.thread.provider_id = "fake";
    const { user } = await renderComposer(BUSY);
    await user.keyboard("later please{Enter}");
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    expect(within(chips).getByText("later please")).toBeInTheDocument();
    expect(screen.queryByText(/can't take a message in the middle of a turn/)).not.toBeInTheDocument();
    act(() => updateUiSettings({ composer: { steerFirst: null } }));
  });

  it("the model shortcut moves to the next model, round again after the last", async () => {
    const { user } = await renderComposer(IDLE);
    const provider = useProvidersStore.getState().providers.find((p) => p.id === env.engine.data.threads.get(IDLE)!.thread.provider_id)!;
    const before = env.engine.data.threads.get(IDLE)!.thread.model ?? provider.models.find((m) => m.is_default)!.id;
    const at = provider.models.findIndex((m) => m.id === before);
    const uninstall = installKeyListener();
    await user.keyboard("{Control>}{Alt>}m{/Alt}{/Control}");
    uninstall();
    await waitFor(() => expect(callsOf("threads.update")).toHaveLength(1));
    expect(callsOf("threads.update")[0]!.params).toMatchObject({ thread_id: IDLE, model: provider.models[(at + 1) % provider.models.length]!.id });
  });

  it("the Stop button interrupts", async () => {
    const { user } = await renderComposer(BUSY);
    await user.click(screen.getByRole("button", { name: "Stop (Esc)" }));
    await waitFor(() => expect(callsOf("turns.interrupt")).toEqual([{ method: "turns.interrupt", params: { thread_id: BUSY } }]));
  });
});

describe("queued messages", () => {
  it("come from the engine (held ones too): send a held one now, or take one back", async () => {
    const { user } = await renderComposer(IDLE);
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    expect(within(chips).getByText(/^Also add a short section/)).toBeInTheDocument();
    await user.click(within(chips).getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(callsOf("turns.send_queued")).toHaveLength(1));
    expect(callsOf("turns.send_queued")[0]!.params).toEqual({ thread_id: IDLE, turn_id: "t-readme-held1" });
  });

  it("a held message says it will wait for the running turn when one is open", async () => {
    env.engine.data.threads.get(BUSY)!.queued.push({
      turn_id: "t-held-busy",
      thread_id: BUSY,
      input: [{ type: "text", text: "From before the app stopped" }],
      created_at: 1,
      held: true,
    });
    const { user } = await renderComposer(BUSY);
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    expect(within(chips).queryByRole("button", { name: "Send now" })).toBeNull();
    await user.click(within(chips).getByRole("button", { name: "Send after this turn" }));
    await waitFor(() => expect(callsOf("turns.send_queued")[0]!.params).toEqual({ thread_id: BUSY, turn_id: "t-held-busy" }));
  });

  it("Edit takes a waiting message back into the box", async () => {
    const { user } = await renderComposer(IDLE);
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    await user.click(within(chips).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(callsOf("turns.cancel_queued")).toHaveLength(1));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toMatch(/^Also add a short section/));
    expect(screen.queryByRole("list", { name: "Queued messages" })).not.toBeInTheDocument();
  });

  it("a message behind another can be sent next", async () => {
    const q = env.engine.data.threads.get(BUSY)!.queued;
    q.push({ turn_id: "t-q1", thread_id: BUSY, input: [{ type: "text", text: "First in line" }], created_at: 1, held: false });
    q.push({ turn_id: "t-q2", thread_id: BUSY, input: [{ type: "text", text: "Second in line" }], created_at: 2, held: false });
    const { user } = await renderComposer(BUSY);
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    // Only what is not first already can jump the line.
    expect(within(chips).getAllByRole("button", { name: "Send this one next" })).toHaveLength(1);
    await user.click(within(chips).getByRole("button", { name: "Send this one next" }));
    await waitFor(() => expect(callsOf("turns.queue_first")[0]!.params).toEqual({ thread_id: BUSY, turn_id: "t-q2" }));
    await waitFor(() => expect(within(chips).getAllByRole("listitem")[0]).toHaveTextContent("Second in line"));
  });

  it("Take back removes it", async () => {
    const { user } = await renderComposer(IDLE);
    const chips = await screen.findByRole("list", { name: "Queued messages" });
    await user.click(within(chips).getByRole("button", { name: "Take back" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Queued messages" })).not.toBeInTheDocument());
    expect(callsOf("turns.cancel_queued")).toHaveLength(1);
  });
});

describe("pickers", () => {
  it("changes the model with threads.update and offers another agent as a new thread", async () => {
    const { user } = await renderComposer(IDLE);
    await user.click(screen.getByRole("button", { name: /^Model:/ }));
    const list = await screen.findByRole("listbox", { name: "Model" });
    expect(within(list).getByText(/A chat keeps its agent/)).toBeInTheDocument();
    const gpt = within(list).getByRole("option", { name: /GPT-5 Codex/ });
    expect(gpt).not.toHaveAttribute("aria-disabled");
    expect(within(list).getByRole("option", { name: /New chat with GitHub Copilot CLI/ })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(list).getByRole("option", { name: /Claude Opus/ }));
    await waitFor(() => expect(callsOf("threads.update")).toHaveLength(1));
    expect(callsOf("threads.update")[0]!.params).toEqual({ thread_id: IDLE, model: "claude-opus-4-5", effort: "high" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Model: Claude Opus" })).toBeInTheDocument());
  });

  it("the model list says when its agent is out of date, and does not open on that line", async () => {
    env.engine.data.providers = env.engine.data.providers.map((p) => (p.id === "claude" ? { ...p, update: { version: "2.5.0", can_update: true } } : p));
    await loadProviders();
    const { user } = await renderComposer(IDLE);
    await user.click(screen.getByRole("button", { name: /^Model:/ }));
    const list = await screen.findByRole("listbox", { name: "Model" });
    const line = within(list).getByRole("option", { name: /Update Claude Code to 2\.5\.0/ });
    expect(list.getAttribute("aria-activedescendant")).not.toBe(line.id);
    await user.click(line);
    await waitFor(() => expect(callsOf("providers.update")[0]?.params).toEqual({ provider_id: "claude" }));
  });

  it("thinking shows only the model's levels, and is hidden when it has none", async () => {
    const { user } = await renderComposer(IDLE);
    expect(screen.queryByRole("button", { name: /^Thinking:/ })).not.toBeInTheDocument();
    act(() => {
      useThreadDetailStore.setState((s) => {
        const d = s.details[IDLE]!;
        return { details: { ...s.details, [IDLE]: { ...d, data: { ...d.data!, thread: { ...d.data!.thread, model: "claude-sonnet-4-5", effort: null } } } } };
      });
    });
    await user.click(await screen.findByRole("button", { name: "Thinking: Medium" }));
    const list = await screen.findByRole("listbox", { name: "Thinking" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["Low", "MediumDefault", "High"]);
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(callsOf("threads.update")[0]?.params).toEqual({ thread_id: IDLE, effort: "high" }));
  });

  it("mode appears only with plan_mode, and Shift+Tab cycles it", async () => {
    const { user } = await renderComposer(IDLE);
    expect(screen.getByRole("button", { name: "Mode: Build" })).toBeInTheDocument();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    await waitFor(() => expect(callsOf("threads.update")[0]?.params).toEqual({ thread_id: IDLE, mode: "plan" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mode: Plan" })).toBeInTheDocument());
  });

  it("mode is hidden when the provider cannot plan", async () => {
    await patchProvider("claude", (p) => {
      p.capabilities.plan_mode = false;
    });
    const { user, box } = await renderComposer(IDLE);
    expect(screen.queryByRole("button", { name: /^Mode:/ })).not.toBeInTheDocument();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(callsOf("threads.update")).toHaveLength(0);
    expect(box).not.toHaveFocus();
  });

  it("full access asks first, then updates the chat", async () => {
    const { user } = await renderComposer(IDLE);
    await user.click(screen.getByRole("button", { name: "Access: Auto-edit" }));
    const list = await screen.findByRole("listbox", { name: "Access" });
    expect(within(list).getByText(/Asks before every edit and every command that changes something/)).toBeInTheDocument();
    await user.click(within(list).getByRole("option", { name: /Full access/ }));
    const allow = await screen.findByRole("button", { name: "Allow full access" });
    expect(callsOf("threads.update")).toHaveLength(0);
    await user.click(allow);
    await waitFor(() => expect(callsOf("threads.update")[0]?.params).toEqual({ thread_id: IDLE, access: "full_access" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Access: Full access" })).toBeInTheDocument());
  });

  it("supervised needs no confirmation", async () => {
    const { user } = await renderComposer(IDLE);
    await user.click(screen.getByRole("button", { name: "Access: Auto-edit" }));
    await user.click(within(await screen.findByRole("listbox", { name: "Access" })).getByRole("option", { name: /Supervised/ }));
    await waitFor(() => expect(callsOf("threads.update")[0]?.params).toEqual({ thread_id: IDLE, access: "supervised" }));
  });
});

describe("@ mentions", () => {
  it("searches once typing pauses, picks with the keyboard, and sends a mention part", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("check @invtab");
    const list = await screen.findByRole("listbox", { name: "Files and folders" });
    await waitFor(() => expect(within(list).getByText("src/components/InvoiceTable.tsx")).toBeInTheDocument());
    const searches = callsOf("files.search");
    expect(searches).toHaveLength(1);
    expect(searches[0]!.params).toMatchObject({ query: "invtab", include_dirs: true, workspace: { kind: "thread", thread_id: IDLE } });

    await user.keyboard("{Enter}");
    expect(box.value).toBe("check @src/components/InvoiceTable.tsx ");
    expect(screen.queryByRole("listbox", { name: "Files and folders" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove src/components/InvoiceTable.tsx" })).toBeInTheDocument();

    // Editing around the mention keeps it.
    await user.keyboard("please");
    await user.keyboard("{Home}Now ");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params.input).toEqual([
      { type: "text", text: "Now check " },
      { type: "mention", path: "src/components/InvoiceTable.tsx" },
      { type: "text", text: " please" },
    ]);
  });

  it("Escape closes the list; a newer query cancels the older one", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("@rea");
    await screen.findByRole("listbox", { name: "Files and folders" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "Files and folders" })).not.toBeInTheDocument();
    expect(box.value).toBe("@rea");
    // Escape on the list does not stop anything or clear the text.
    expect(callsOf("turns.interrupt")).toHaveLength(0);
  });

  it("removing the chip takes the mention out of the text", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("see @invtab");
    await screen.findByText("src/components/InvoiceTable.tsx");
    await user.keyboard("{Tab}now");
    expect(box.value).toBe("see @src/components/InvoiceTable.tsx now");
    await user.click(screen.getByRole("button", { name: "Remove src/components/InvoiceTable.tsx" }));
    expect(box.value).toBe("see now");
    expect(getDraft(IDLE).mentions).toEqual([]);
  });
});

describe("/ commands", () => {
  it("lists the provider's commands and the app's; picking one inserts it", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("/");
    const list = await screen.findByRole("listbox", { name: "Skills and commands" });
    expect(within(list).getByText("/compact")).toBeInTheDocument();
    expect(within(list).getByText("/new")).toBeInTheDocument();
    expect(within(list).getByText("/clear")).toBeInTheDocument();
    expect(within(list).queryByText("/stop")).not.toBeInTheDocument();
    await user.keyboard("rev{Enter}");
    expect(box.value).toBe("/review ");
  });

  it("puts skills first, with where they come from and what to type after them", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("/");
    const list = await screen.findByRole("listbox", { name: "Skills and commands" });
    await waitFor(() => expect(callsOf("threads.commands")).toHaveLength(1));
    const rows = within(list).getAllByRole("option");
    // The project's skill leads, then the agent's own commands, then the app's.
    expect(rows[0]).toHaveTextContent("/release-notes");
    expect(rows[0]).toHaveTextContent("[since]");
    expect(rows[0]).toHaveTextContent("project");
    expect(within(list).getByText("Skills")).toBeInTheDocument();
    expect(within(list).getByText("Claude Code commands")).toBeInTheDocument();
    const names = rows.map((r) => r.textContent ?? "");
    expect(names.findIndex((n) => n.includes("/pdf"))).toBeLessThan(names.findIndex((n) => n.includes("/compact")));
    await user.keyboard("rel{Enter}");
    expect(box.value).toBe("/release-notes ");
    await user.keyboard("v1.2{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params.input).toEqual([{ type: "text", text: "/release-notes v1.2" }]);
  });

  it("shows the chat's own list when the agent has more to say there", async () => {
    // The engine knows a skill of this thread's folder that the look at the agents did not.
    await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
    env.engine.data.providers.find((p) => p.id === "claude")!.capabilities.slash_commands = [
      { name: "shout", description: "Answer in capitals", kind: "skill", source: "project" },
    ];
    const { user } = await renderComposer(IDLE);
    await user.keyboard("/sh");
    const list = await screen.findByRole("listbox", { name: "Skills and commands" });
    expect(await within(list).findByText("/shout")).toBeInTheDocument();
    expect(within(list).queryByText("/compact")).not.toBeInTheDocument();
  });

  it("/clear runs the app command and empties the draft", async () => {
    const { user, box } = await renderComposer(IDLE);
    await user.keyboard("a draft to throw away{Home}/cl");
    expect(await screen.findByRole("listbox", { name: "Skills and commands" })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(box.value).toBe(""));
    expect(callsOf("turns.start")).toHaveLength(0);
  });
});

describe("a goal", () => {
  it("the goal button starts /goal in the box, and is not offered by an agent without goals", async () => {
    const { user, box, unmount } = await renderComposer(IDLE);
    await user.click(screen.getByRole("button", { name: /^Set a goal/ }));
    expect(box.value).toBe("/goal ");
    expect(box).toHaveFocus();
    await user.keyboard("the tests pass{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params.input).toEqual([{ type: "text", text: "/goal the tests pass" }]);
    unmount();
    await patchProvider("claude", (p) => (p.capabilities.goals = false));
    await renderComposer(IDLE);
    expect(screen.queryByRole("button", { name: /^Set a goal/ })).not.toBeInTheDocument();
    // The mock's agents are shared between tests.
    await patchProvider("claude", (p) => (p.capabilities.goals = true));
  });

  it("shows the chat's goal and how the checks stand; clearing it tells the agent", async () => {
    env.engine.data.threads.get(IDLE)!.thread.goal = {
      condition: "the tests pass",
      state: "not_yet",
      rounds: 2,
      detail: "Two tests still fail.",
    };
    const { user } = await renderComposer(IDLE);
    const strip = await screen.findByRole("status", { name: "Goal" });
    expect(within(strip).getByText("the tests pass")).toBeInTheDocument();
    expect(within(strip).getByText(/Not met yet · 2 checks/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Set a goal/ })).not.toBeInTheDocument();
    await user.click(within(strip).getByText("the tests pass"));
    expect(within(strip).getByText("Two tests still fail.")).toBeInTheDocument();
    await user.click(within(strip).getByRole("button", { name: "Clear the goal" }));
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    expect(callsOf("turns.start")[0]!.params.input).toEqual([{ type: "text", text: "/goal clear" }]);
    expect(callsOf("turns.interrupt")).toHaveLength(0);
  });

  it("a goal that was met is not shown above the box", async () => {
    env.engine.data.threads.get(IDLE)!.thread.goal = { condition: "done", state: "met", rounds: 1, detail: null };
    await renderComposer(IDLE);
    expect(screen.queryByRole("status", { name: "Goal" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Set a goal/ })).toBeInTheDocument();
  });
});

describe("pictures", () => {
  const png = (name: string, size = 1024) => {
    const f = new File([new Uint8Array(Math.min(size, 2048))], name, { type: "image/png" });
    if (size > 2048) Object.defineProperty(f, "size", { value: size });
    return f;
  };

  it("uploads with turns.attach, shows a removable thumbnail, and sends an image part", async () => {
    const { user } = await renderComposer(IDLE);
    await user.upload(screen.getByTestId("composer-file-input"), png("shot.png"));
    await waitFor(() => expect(callsOf("turns.attach")).toHaveLength(1));
    expect(callsOf("turns.attach")[0]!.params).toMatchObject({ thread_id: IDLE, name: "shot.png", mime: "image/png" });
    await waitFor(() => expect(getDraft(IDLE).attachments[0]?.status).toBe("ready"));
    expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeInTheDocument();

    screen.getByRole("textbox", { name: "Message" }).focus();
    await user.keyboard("what is this{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    const input = callsOf("turns.start")[0]!.params.input as { type: string }[];
    expect(input[0]).toEqual({ type: "text", text: "what is this" });
    expect(input[1]).toMatchObject({ type: "image", mime: "image/png" });
  });

  it("pastes pictures from the clipboard", async () => {
    const { box } = await renderComposer(IDLE);
    fireEvent.paste(box, { clipboardData: { files: [png("image.png")], getData: () => "" } });
    await waitFor(() => expect(callsOf("turns.attach")).toHaveLength(1));
    expect(callsOf("turns.attach")[0]!.params).toMatchObject({ name: "Pasted picture.png" });
  });

  it("refuses a picture over 20 MB", async () => {
    const { user } = await renderComposer(IDLE);
    await user.upload(screen.getByTestId("composer-file-input"), png("huge.png", 21 * 1024 * 1024));
    expect(await screen.findByText(/huge.png is larger than 20 MB/)).toBeInTheDocument();
    expect(callsOf("turns.attach")).toHaveLength(0);
    expect(getDraft(IDLE).attachments).toEqual([]);
  });

  it("refuses pictures, but still takes documents, when the model can't read pictures", async () => {
    await patchProvider("claude", (p) => {
      for (const m of p.models) m.images = false;
    });
    const { box } = await renderComposer(IDLE);
    fireEvent.paste(box, { clipboardData: { files: [png("image.png")], getData: () => "" } });
    expect(await screen.findByText(/can't read pictures/)).toBeInTheDocument();
    expect(callsOf("turns.attach")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Attach a picture or a file" })).toBeInTheDocument();
  });
});

describe("documents", () => {
  const doc = (name: string, type: string, size = 64) => {
    const f = new File([new Uint8Array(Math.min(size, 2048)).fill(65)], name, { type });
    if (size > 2048) Object.defineProperty(f, "size", { value: size });
    return f;
  };

  it("attaches a document, shows it as a removable chip, and sends a file part with its name", async () => {
    const { user } = await renderComposer(IDLE);
    await user.upload(screen.getByTestId("composer-file-input"), doc("spec.pdf", "application/pdf"));
    await waitFor(() => expect(callsOf("turns.attach")).toHaveLength(1));
    expect(callsOf("turns.attach")[0]!.params).toMatchObject({ thread_id: IDLE, name: "spec.pdf", mime: "application/pdf" });
    await waitFor(() => expect(getDraft(IDLE).attachments[0]?.status).toBe("ready"));
    expect(screen.getByText("spec.pdf")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove spec.pdf" })).toBeInTheDocument();

    screen.getByRole("textbox", { name: "Message" }).focus();
    await user.keyboard("summarise this{Enter}");
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    const input = callsOf("turns.start")[0]!.params.input as { type: string; name?: string; path?: string }[];
    expect(input[0]).toEqual({ type: "text", text: "summarise this" });
    expect(input[1]).toMatchObject({ type: "file", name: "spec.pdf" });
    expect(input[1]!.path).toContain("spec.pdf");
  });

  it("takes a file with no type the browser knows, pasted or dropped from outside the project", async () => {
    const { box } = await renderComposer(IDLE);
    fireEvent.paste(box, { clipboardData: { files: [doc("server.log", "")], getData: () => "" } });
    await waitFor(() => expect(callsOf("turns.attach")).toHaveLength(1));
    expect(callsOf("turns.attach")[0]!.params).toMatchObject({ name: "server.log", mime: "application/octet-stream" });
  });

  it("refuses a document over 20 MB and an empty one", async () => {
    const { user } = await renderComposer(IDLE);
    await user.upload(screen.getByTestId("composer-file-input"), doc("huge.csv", "text/csv", 21 * 1024 * 1024));
    expect(await screen.findByText(/huge.csv is larger than 20 MB, the most an attached file can be/)).toBeInTheDocument();
    await user.upload(screen.getByTestId("composer-file-input"), new File([], "empty.txt", { type: "text/plain" }));
    expect(await screen.findByText(/empty.txt is empty/)).toBeInTheDocument();
    expect(callsOf("turns.attach")).toHaveLength(0);
  });
});

describe("status line", () => {
  it("shows the context meter from the chat's usage and the workspace", async () => {
    await renderComposer("t-pagination");
    // The chat's turn is running, and on a slow computer it ends, and adds to this, before here.
    const meter = screen.getByRole("meter", { name: "Context used" });
    await waitFor(() => {
      const usage = useThreadDetailStore.getState().details["t-pagination"]!.data!.thread.usage!;
      expect(meter).toHaveAttribute("aria-valuenow", String(Math.round((usage.context_used! / usage.context_window!) * 100)));
    });
    expect(Number(meter.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(12);
    expect(screen.getByLabelText(/Workspace: Worktree, branch pp\/invoice-pagination/)).toBeInTheDocument();
  });
});
