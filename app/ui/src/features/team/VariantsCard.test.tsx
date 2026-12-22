import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { NeedsYouBar } from "@/features/approvals";
import { itemText } from "@/features/timeline/find/search";
import { workingLabel } from "@/features/timeline/model/describe";
import { EngineError } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { seedTeam, TEAM_MAIN_THREAD_ID, TEAM_VARIANT_THREAD_IDS, TEAM_VARIANTS_ITEM_ID } from "@/lib/engine/mock/seed/showcase";
import type { Item, MethodName, VariantOption, VariantsState } from "@/protocol";
import { loadProjects, loadThreadDetail, useItem, useProvidersStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { forgetVariantPictures } from "./variantPictures";
import { VariantsCard } from "./VariantsCard";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];
/** What the engine refuses, by method, with the words it says. */
let refused: Partial<Record<MethodName, string>>;

beforeEach(async () => {
  window.location.hash = "";
  forgetVariantPictures();
  env = await setupMockEngine();
  seedTeam(env.engine.data, PROJECT_IDS.notes, Date.now());
  calls = [];
  refused = {};
  const original = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    const no = refused[method];
    return no ? Promise.reject(new EngineError({ code: "invalid", message: no })) : original(method, params, options);
  }) as typeof env.engine.call);
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
  window.location.hash = "";
});

/** The card as the timeline draws it: from the store, so the engine's answer redraws it. */
function Card() {
  const item = useItem(TEAM_MAIN_THREAD_ID, TEAM_VARIANTS_ITEM_ID);
  return item ? <VariantsCard item={item} /> : null;
}

async function open() {
  await loadProjects();
  await loadThreadDetail(TEAM_MAIN_THREAD_ID);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Card />
    </TooltipProvider>,
  );
  await screen.findByRole("region", { name: "Versions" });
  return user;
}

const answers = () => calls.filter((c) => c.method === "team.variant_answer").map((c) => c.params);
const asked = () => calls.filter((c) => c.method === "team.variant_picture").map((c) => c.params.picture_id as string);
const columns = () => within(screen.getByRole("list", { name: "Versions to compare" })).getAllByRole("listitem");
const inEngine = () => {
  const k = env.engine.data.threads.get(TEAM_MAIN_THREAD_ID)!.items.find((i) => i.id === TEAM_VARIANTS_ITEM_ID)!.kind;
  if (k.type !== "variants") throw new Error("not versions");
  return k;
};

const option = (n: number, patch: Partial<VariantOption> = {}): VariantOption => ({ run: `run-${n}`, helper: `maker${n}`, direction: null, state: "ready", note: null, pictures: [], ...patch });
const made = (state: VariantsState, options: VariantOption[] = [option(1, { note: "Big type." }), option(2, { direction: "Dense" }), option(3)]): Item => ({
  id: "versions-1",
  thread_id: "t-x",
  turn_id: "turn-1",
  seq: 1,
  status: "completed",
  created_at: 0,
  completed_at: 1,
  parent_id: null,
  kind: { type: "variants", brief: "Three takes on the header.", options, state },
});

describe("an open set of versions", () => {
  it("has a column for each version, drawn by how far along it is", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Versions · 3" })).toBeInTheDocument();
    expect(screen.getByText("2 of 3 ready")).toBeInTheDocument();
    expect(screen.getByText(/Redesign the weekly review page/)).toBeInTheDocument();
    const cols = columns();
    expect(cols).toHaveLength(3);
    expect(within(cols[0]!).getByText("Version 1 · writer")).toBeInTheDocument();
    expect(within(cols[0]!).getByText("Cards, one per topic")).toBeInTheDocument();
    expect(within(cols[0]!).getByText(/wide card at the top/)).toBeInTheDocument();
    expect(within(cols[1]!).getByText("Version 2 · researcher")).toBeInTheDocument();
    expect(within(cols[0]!).getByRole("button", { name: /^Choose this one/ })).toBeEnabled();
    expect(within(cols[2]!).getByText("Being made")).toBeInTheDocument();
    expect(within(cols[2]!).getByRole("button", { name: /^Choose this one/ })).toBeDisabled();
  });

  it("says when a version failed or has no pictures, and that all are done", () => {
    render(<VariantsCard item={made({ state: "open" }, [option(1), option(2, { state: "failed", note: "The build broke." })])} />);
    expect(screen.getByText("Choose one")).toBeInTheDocument();
    const cols = columns();
    expect(within(cols[0]!).getByText("Its helper took no pictures. Open its chat to see what it made.")).toBeInTheDocument();
    expect(within(cols[1]!).getByText("No version came of this one")).toBeInTheDocument();
    expect(within(cols[1]!).getByText("The build broke.")).toBeInTheDocument();
    expect(within(cols[1]!).getByRole("button", { name: /^Choose this one/ })).toBeDisabled();
    // One size, one theme at most: nothing to switch.
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("asks the engine for each version's picture and shows it, largest size and light first", async () => {
    await open();
    const img = await screen.findByRole("img", { name: "Version 1 by writer, desktop, light" });
    expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);
    expect(await screen.findByRole("img", { name: "Version 2 by researcher, desktop, light" })).toBeInTheDocument();
    expect(asked().sort()).toEqual(["notes-v1-desktop-light", "notes-v2-desktop-light"]);
    expect(calls.find((c) => c.method === "team.variant_picture")!.params.thread_id).toBe(TEAM_MAIN_THREAD_ID);
    expect(screen.getByRole("radio", { name: "Desktop" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
  });

  it("switches size and theme, and does not ask again for a picture it has", async () => {
    const user = await open();
    await screen.findByRole("img", { name: "Version 1 by writer, desktop, light" });
    await user.click(screen.getByRole("radio", { name: "Phone" }));
    expect(await screen.findByRole("img", { name: "Version 1 by writer, phone, light" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Version 1 by writer, desktop, light" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    expect(await screen.findByRole("img", { name: "Version 2 by researcher, phone, dark" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Light" }));
    await user.click(screen.getByRole("radio", { name: "Desktop" }));
    // Already here: shown at once.
    expect(screen.getByRole("img", { name: "Version 1 by writer, desktop, light" })).toBeInTheDocument();
    await waitFor(() => expect(asked()).toHaveLength(6));
    expect(new Set(asked()).size).toBe(6);
    expect(asked().filter((id) => id === "notes-v1-desktop-light")).toHaveLength(1);
  });

  it("says so when a picture cannot be loaded", async () => {
    refused["team.variant_picture"] = "Gone.";
    await open();
    expect(await screen.findAllByText("The picture could not be loaded.")).toHaveLength(2);
  });

  it("asks before choosing, then sends the version's own chat as the pick", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Choose this one: version 2" }));
    const dialog = await screen.findByRole("dialog", { name: "Choose version 2?" });
    expect(dialog).toHaveTextContent("The other versions are put away");
    expect(answers()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Choose it" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toEqual({ thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_VARIANTS_ITEM_ID, answer: { kind: "pick", run: TEAM_VARIANT_THREAD_IDS[1] } });

    // The engine's answer makes it a set to read.
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Choose this one/ })).not.toBeInTheDocument());
    const cols = columns();
    expect(within(cols[1]!).getByText("Chosen")).toBeInTheDocument();
    expect(cols[1]).toHaveAttribute("aria-current", "true");
    expect(within(cols[0]!).getByText("Put away")).toBeInTheDocument();
    expect(within(cols[2]!).getByText("Put away")).toBeInTheDocument();
    expect(inEngine().state).toEqual({ state: "picked", run: TEAM_VARIANT_THREAD_IDS[1] });
  });

  it("does nothing when the person thinks better of choosing", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Choose this one: version 1" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(answers()).toHaveLength(0);
  });

  it("asks for a mix with what the person wrote", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Mix these" }));
    const field = screen.getByPlaceholderText("Header from version 1, spacing from version 3");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Say what to take from each version first.");
    await user.type(field, "Cards from version 1, the list from version 2");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ item_id: TEAM_VARIANTS_ITEM_ID, answer: { kind: "mix", text: "Cards from version 1, the list from version 2" } });
    expect(await screen.findByText("Mix asked")).toBeInTheDocument();
    expect(screen.getByText("Cards from version 1, the list from version 2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mix these" })).not.toBeInTheDocument();
  });

  it("asks before dropping them all, then sends the drop", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Drop all" }));
    const dialog = await screen.findByRole("dialog", { name: "Drop all versions?" });
    expect(dialog).toHaveTextContent("Their work is put away and cannot be merged afterwards.");
    expect(answers()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Drop all" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ answer: { kind: "drop" } });
    expect(await screen.findByText("Dropped")).toBeInTheDocument();
    expect(inEngine().state).toEqual({ state: "dropped" });
  });

  it("says under the buttons what the engine could not do, and stays as it was", async () => {
    const user = await open();
    refused["team.variant_answer"] = "That version's copy is gone.";
    await user.click(screen.getByRole("button", { name: "Choose this one: version 1" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Choose it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That version's copy is gone.");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Choose this one: version 1" })).toBeEnabled();
    expect(inEngine().state).toEqual({ state: "open" });
  });

  it("opens a version's chat", async () => {
    const user = await open();
    await user.click(screen.getByRole("link", { name: "Open chat of version 2" }));
    expect(window.location.hash).toBe(`#/t/${TEAM_VARIANT_THREAD_IDS[1]}`);
  });

  it("shows a picture large, and steps between the versions with the buttons and the arrow keys", async () => {
    const user = await open();
    await screen.findByRole("img", { name: "Version 1 by writer, desktop, light" });
    await user.click(screen.getByRole("button", { name: "Open version 1 large" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Version 1 · writer" })).toBeInTheDocument();
    expect(within(dialog).getByRole("img", { name: "Version 1 by writer, desktop, light" })).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("heading", { name: "Version 2 · researcher" })).toBeInTheDocument();
    expect(within(dialog).getByRole("img", { name: "Version 2 by researcher, desktop, light" })).toBeInTheDocument();
    // Only the two with pictures: the next one round is the first again.
    await user.click(within(dialog).getByRole("button", { name: "Next version" }));
    expect(within(dialog).getByRole("heading", { name: "Version 1 · writer" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Previous version" }));
    expect(within(dialog).getByRole("heading", { name: "Version 2 · researcher" })).toBeInTheDocument();
    await user.keyboard("{ArrowLeft}");
    expect(within(dialog).getByRole("heading", { name: "Version 1 · writer" })).toBeInTheDocument();
    // Nothing new was asked for: the large view shows the pictures already loaded.
    expect(asked()).toHaveLength(2);
  });
});

describe("an answered set of versions", () => {
  it("is only read, with the chosen one marked", () => {
    render(<VariantsCard item={made({ state: "picked", run: "run-2" })} />);
    expect(screen.getByRole("heading", { name: "Versions · 3" })).toBeInTheDocument();
    const cols = columns();
    expect(within(cols[1]!).getByText("Chosen")).toBeInTheDocument();
    expect(within(cols[1]!).getByText("Dense")).toBeInTheDocument();
    expect(within(cols[0]!).getByText("Put away")).toBeInTheDocument();
    expect(within(cols[0]!).getByText("Big type.")).toBeInTheDocument();
    expect(cols[0]!.className).toContain("opacity-50");
    expect(cols[1]!.className).not.toContain("opacity-50");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("shows what mix the person asked for, and dims them all when dropped", () => {
    const { unmount } = render(<VariantsCard item={made({ state: "mix_asked", text: "Header of 1, footer of 3." })} />);
    expect(screen.getByText("Mix asked")).toBeInTheDocument();
    expect(screen.getByText("Header of 1, footer of 3.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    unmount();
    render(<VariantsCard item={made({ state: "dropped" })} />);
    expect(screen.getByText("Dropped")).toBeInTheDocument();
    expect(columns().every((c) => c.className.includes("opacity-50"))).toBe(true);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("can be found by its brief, helpers, directions and notes, and an open one with a version ready says the agent waits", () => {
    const text = itemText(made({ state: "mix_asked", text: "A bit of both." }));
    for (const word of ["Three takes on the header.", "maker2", "Dense", "Big type.", "A bit of both."]) expect(text).toContain(word);
    expect(workingLabel(made({ state: "open" }))).toEqual({ label: "Waiting for you", quiet: false });
    expect(workingLabel(made({ state: "open" }, [option(1, { state: "working" })])).label).toBe("Working");
    expect(workingLabel(made({ state: "picked", run: "run-1" })).label).toBe("Working");
  });
});

describe("around the versions", () => {
  it("the strip above the message box stays quiet while a version is still being made", async () => {
    await loadThreadDetail(TEAM_MAIN_THREAD_ID);
    render(<NeedsYouBar threadId={TEAM_MAIN_THREAD_ID} />);
    expect(await screen.findByText("The plan is waiting for you")).toBeInTheDocument();
    expect(screen.queryByText("Versions are ready to choose from")).not.toBeInTheDocument();
  });

  it("the strip says the versions are ready once all are done, until they are answered", async () => {
    inEngine().options[2]!.state = "failed";
    await loadThreadDetail(TEAM_MAIN_THREAD_ID);
    render(<NeedsYouBar threadId={TEAM_MAIN_THREAD_ID} />);
    const line = await screen.findByText("Versions are ready to choose from");
    expect(within(line.parentElement!).getByRole("button", { name: "Show" })).toBeInTheDocument();
    await act(() => env.engine.call("team.variant_answer", { thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_VARIANTS_ITEM_ID, answer: { kind: "drop" } }));
    await waitFor(() => expect(screen.queryByText("Versions are ready to choose from")).not.toBeInTheDocument());
  });

  it("the mock refuses a version that is not ready, an empty mix and a second answer, and draws a picture for each id", async () => {
    const answer = (a: Parameters<typeof env.engine.call<"team.variant_answer">>[1]["answer"]) => env.engine.call("team.variant_answer", { thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_VARIANTS_ITEM_ID, answer: a });
    await expect(answer({ kind: "pick", run: TEAM_VARIANT_THREAD_IDS[2] })).rejects.toThrow(/not ready/);
    await expect(answer({ kind: "mix", text: "  " })).rejects.toThrow(/Say what/);
    const light = await env.engine.call("team.variant_picture", { thread_id: TEAM_MAIN_THREAD_ID, picture_id: "notes-v1-desktop-light" });
    const dark = await env.engine.call("team.variant_picture", { thread_id: TEAM_MAIN_THREAD_ID, picture_id: "notes-v1-desktop-dark" });
    const other = await env.engine.call("team.variant_picture", { thread_id: TEAM_MAIN_THREAD_ID, picture_id: "notes-v2-desktop-light" });
    expect(light.mime).toBe("image/svg+xml");
    expect(atob(light.data)).toMatch(/^<svg /);
    expect(new Set([light.data, dark.data, other.data]).size).toBe(3);
    await expect(env.engine.call("team.variant_picture", { thread_id: TEAM_MAIN_THREAD_ID, picture_id: "nope" })).rejects.toThrow(/no longer there/);
    await answer({ kind: "pick", run: TEAM_VARIANT_THREAD_IDS[0] });
    await expect(answer({ kind: "drop" })).rejects.toThrow(/already/);
  });
});
