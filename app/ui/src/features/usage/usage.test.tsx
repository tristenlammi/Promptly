import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { StatusLine } from "@/features/composer/StatusLine";
import type { MethodName, ProvidersUsageResult, RateLimits } from "@/protocol";
import { loadUsage, useProjectsStore, useProvidersStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { UsageChip } from "./UsageChip";
import { UsageMeters } from "./UsageMeters";
import { maxUsed } from "./usage";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const HOUR = 3_600_000;

/** What Claude last said in this test; the engine's `providers.usage` then says the same. */
let told: RateLimits | null;

beforeEach(async () => {
  told = null;
  env = await setupMockEngine();
  const real = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    const answer = real(method, params, options);
    if (method !== "providers.usage") return answer;
    return (answer as Promise<ProvidersUsageResult>).then((u) => {
      const said = told;
      return said ? { ...u, limits: [...u.limits.filter((k) => k.limits.provider_id !== said.provider_id), { limits: said, seen_at: Date.now() }] } : u;
    });
  }) as typeof env.engine.call);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
});

/**
 * What the agent said of its plan, as a `providers.limits` event leaves it in the store. The
 * mock's own turn says its limits when it ends: this waits for that first, so nothing it says
 * arrives later and replaces these.
 */
async function claudeSays(fiveHours: number, week: number) {
  await waitFor(() => expect(useProvidersStore.getState().limits.claude).toBeDefined());
  const said: RateLimits = {
    provider_id: "claude",
    windows: [
      { label: "5 hours", used_percent: fiveHours, resets_at: Date.now() + 3 * HOUR },
      { label: "week", used_percent: week, resets_at: null },
    ],
  };
  told = said;
  act(() => useProvidersStore.setState((s) => ({ limits: { ...s.limits, claude: said } })));
}

describe("usage", () => {
  it("takes the fullest window", () => {
    expect(maxUsed(undefined)).toBeNull();
    expect(maxUsed({ provider_id: "x", windows: [{ label: "day", status: "allowed", resets_at: null }] })).toBeNull();
    expect(maxUsed({ provider_id: "x", windows: [{ label: "5 hours", used_percent: 20, resets_at: null }, { label: "week", used_percent: 71, resets_at: null }] })).toBe(71);
  });

  it("asks the engine once and keeps the turns it counted", async () => {
    await loadUsage();
    const s = useProvidersStore.getState();
    expect(s.usageStatus).toBe("ready");
    const fromEngine = await env.engine.call("providers.usage", {});
    expect(s.turnsLastDay).toEqual(Object.fromEntries(fromEngine.turns_last_day.map((t) => [t.provider_id, t.turns])));
  });
});

describe("the usage meters", () => {
  it("draw a bar per window an agent reports, in the warning colour from the hold point up", async () => {
    await claudeSays(62, 21);
    render(<UsageMeters holdPercent={60} />);
    const list = await screen.findByRole("list", { name: "Subscriptions" });

    const short = within(list).getByRole("meter", { name: "Claude Code, 5 hours" });
    expect(short).toHaveAttribute("aria-valuenow", "62");
    expect(short).toHaveAttribute("data-held", "true");
    expect(within(list).getByText("62% · resets in 3 h")).toBeInTheDocument();

    const week = within(list).getByRole("meter", { name: "Claude Code, week" });
    expect(week).toHaveAttribute("aria-valuenow", "21");
    expect(week).not.toHaveAttribute("data-held");
    expect(within(list).getByText("21%")).toBeInTheDocument();
    expect(within(list).getByText("Week")).toBeInTheDocument();
  });

  it("say so for an installed agent that reports nothing, with the turns the app counted", async () => {
    await claudeSays(10, 5);
    useProvidersStore.setState({ turnsLastDay: { codex: 4, opencode: 1 }, usageStatus: "ready" });
    render(<UsageMeters />);
    const list = await screen.findByRole("list", { name: "Subscriptions" });
    const { turns_last_day } = await env.engine.call("providers.usage", {});
    const counted = (id: string) => turns_last_day.find((t) => t.provider_id === id)?.turns ?? 0;
    const line = (n: number) => `Not reported by the agent${n} ${n === 1 ? "turn" : "turns"} in the last daycounted by the app`;
    // The meters look again when shown, so the engine's own count is what stays.
    await waitFor(() => {
      const codex = within(list).getByText("Codex").closest("li")!;
      expect(codex).toHaveTextContent(line(counted("codex")));
    });
    expect(within(list).getByText("OpenCode").closest("li")).toHaveTextContent(line(counted("opencode")));
    // An agent that is not installed has no row.
    expect(within(list).queryByText("Gemini CLI")).toBeNull();
    expect(within(list).getAllByRole("meter")).toHaveLength(2);
  });
});

describe("the usage chip", () => {
  it("shows nothing until an agent reports", () => {
    act(() => useProvidersStore.setState({ limits: {} }));
    const { container } = render(<UsageChip />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says each agent's fullest window in words, with a small bar, after who leads", async () => {
    await claudeSays(12, 30);
    render(<UsageChip projectId="p-acme-web" lead="Opus 5.5" />);
    const chip = screen.getByRole("button", { name: "Opus 5.5 leads. Claude 30% used" });
    expect(chip).toHaveTextContent("Opus 5.5 leads·Claude 30% used");
    expect(chip.querySelectorAll("[data-usage-bar]")).toHaveLength(1);
    expect(within(chip).getByText("Claude 30% used")).not.toHaveAttribute("data-held");
  });

  it("turns to the warning colour at the project's hold point", async () => {
    await claudeSays(62, 88);
    render(<UsageChip projectId="p-acme-web" />);
    await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
    const chip = screen.getByRole("button", { name: "Claude 88% used" });
    // The seeded project holds work back at 80%.
    expect(within(chip).getByText("Claude 88% used")).toHaveAttribute("data-held", "true");
  });

  it("opens to every subscription as a meter, and the way to the project's limits", async () => {
    await claudeSays(62, 30);
    const user = userEvent.setup();
    render(<UsageChip projectId="p-acme-web" />);
    await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
    await user.click(screen.getByRole("button", { name: "Claude 62% used" }));
    expect(await screen.findByText("Your subscriptions")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Subscriptions" });
    expect(within(list).getByRole("meter", { name: "Claude Code, 5 hours" })).toHaveAttribute("aria-valuenow", "62");
    expect(within(list).getByRole("meter", { name: "Claude Code, week" })).toHaveAttribute("aria-valuenow", "30");
    expect(screen.getByText(/Work is held back from an agent at 80% used\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "the project's setup" })).toHaveAttribute("href", "#/p/p-acme-web/setup");
  });

  it("has no link to a setup when no project is in view", async () => {
    await claudeSays(62, 30);
    const user = userEvent.setup();
    render(<UsageChip />);
    await user.click(screen.getByRole("button", { name: "Claude 62% used" }));
    expect(await screen.findByText("Work is held back from an agent at 80% used.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the status line", () => {
  it("names the agent and the window beside each figure, and opens to the meters", async () => {
    await claudeSays(12, 30);
    const { thread } = await env.engine.call("threads.get", { thread_id: "t-pagination" });
    expect(thread.provider_id).toBe("claude");
    const user = userEvent.setup();
    render(<StatusLine thread={thread} />, { wrapper: TooltipProvider });
    const limits = screen.getByRole("button", { name: /^Claude subscription: 5 hours 12% used, resets in 3 h; week 30% used$/ });
    expect(limits).toHaveTextContent("Claude5 hours 12% used·week 30% used");
    // The other number says it is the conversation's context.
    expect(screen.getByRole("meter", { name: "Context used" })).toHaveTextContent(/^context\d+%$/);
    await user.click(limits);
    expect(await screen.findByText("Your subscriptions")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Claude Code, week" })).toHaveAttribute("aria-valuenow", "30");
  });
});
