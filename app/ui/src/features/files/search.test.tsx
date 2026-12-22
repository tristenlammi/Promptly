import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workspaceKey } from "@/stores/git";
import { getMemory } from "./store";
import { ACME, diskOf, renderPanel, setup, spyCalls, user, type Env } from "./testkit";

let env: Env;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.stop());

describe("filter (fuzzy file names)", () => {
  it("switches the tree to search results and back, searching once for what was typed", async () => {
    const calls = spyCalls(env);
    renderPanel(ACME);
    await screen.findByRole("treeitem", { name: /^src/ });
    const u = user();
    act(() => screen.getByRole("textbox", { name: "Filter files" }).focus());
    await u.keyboard("invtab");
    const list = await screen.findByRole("listbox", { name: "Matching files" });
    expect(await within(list).findByRole("option", { name: /InvoiceTable\.tsx/ })).toBeInTheDocument();
    expect(screen.queryByRole("tree")).toBeNull();
    // Debounced: the keystrokes became one search.
    expect(calls.of("files.search")).toHaveLength(1);
    expect(calls.of("files.search")[0]).toMatchObject({ query: "invtab" });

    await u.keyboard("{Escape}");
    expect(await screen.findByRole("tree", { name: "Files" })).toBeInTheDocument();
  });

  it("opens the highlighted result with the arrows and Enter", async () => {
    renderPanel(ACME);
    await screen.findByRole("treeitem", { name: /^src/ });
    const u = user();
    act(() => screen.getByRole("textbox", { name: "Filter files" }).focus());
    await u.keyboard("format");
    await screen.findByRole("option", { name: /format\.ts/ });
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("tab", { name: /\.ts/ })).toBeInTheDocument();
  });

  it("says when nothing matches", async () => {
    renderPanel(ACME);
    await screen.findByRole("treeitem", { name: /^src/ });
    act(() => screen.getByRole("textbox", { name: "Filter files" }).focus());
    await user().keyboard("qqqqzzzz");
    expect(await screen.findByText("No files match")).toBeInTheDocument();
  });
});

describe("search in files", () => {
  async function openSearch() {
    renderPanel(ACME);
    const u = user();
    await u.click(await screen.findByRole("radio", { name: "Search" }));
    await screen.findByRole("textbox", { name: "Search in files" });
    return u;
  }

  it("groups matches by file with line numbers and the match marked", async () => {
    const u = await openSearch();
    await u.keyboard("useInvoices");
    const list = await screen.findByRole("listbox", { name: "Search results" });
    await waitFor(() => expect(within(list).getAllByRole("option").length).toBeGreaterThan(1));
    expect(within(list).getByText("App.tsx")).toBeInTheDocument();
    const marks = list.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThan(0);
    expect(marks[0]?.textContent?.toLowerCase()).toBe("useinvoices");
    expect(screen.getByText(/\d+ matches? in \d+ files?/)).toBeInTheDocument();
  });

  it("is case-insensitive until asked, and can use a regular expression", async () => {
    const u = await openSearch();
    await u.keyboard("usestate");
    await screen.findAllByRole("option", { name: /useState/ });

    await u.click(screen.getByRole("button", { name: "Match case" }));
    expect(await screen.findByText("No matches")).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "Match case" }));
    await u.click(screen.getByRole("button", { name: "Regular expression" }));
    await u.click(screen.getByRole("button", { name: "Clear search" }));
    await u.keyboard("use(State|Memo)\\b");
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    expect(screen.getAllByRole("option").some((o) => /useMemo/.test(o.textContent ?? ""))).toBe(true);
  });

  it("shows the engine's sentence for an expression that does not parse", async () => {
    const calls = spyCalls(env);
    const u = await openSearch();
    await u.click(screen.getByRole("button", { name: "Regular expression" }));
    await u.keyboard("(");
    expect(await screen.findByRole("alert")).toHaveTextContent("That is not a valid regular expression.");
    expect(calls.of("files.grep").at(-1)).toMatchObject({ regex: true, query: "(" });
  });

  it("says when there are more matches than it shows", async () => {
    diskOf(env).write("many.txt", { kind: "text", text: "needle here\n".repeat(400) });
    const u = await openSearch();
    await u.keyboard("needle");
    expect(await screen.findByText(/Showing the first 300 matches/)).toBeInTheDocument();
  });

  it("opens the file at the line when a match is clicked, and stays in search", async () => {
    const u = await openSearch();
    await u.keyboard("paginate");
    const hit = await screen.findByRole("option", { name: /paginate/ });
    await u.click(hit);
    const m = getMemory(workspaceKey(ACME));
    expect(m.active).toBe("src/lib/pagination.ts");
    expect(m.goto).toMatchObject({ path: "src/lib/pagination.ts", line: 1 });
    expect(await screen.findByRole("tab", { name: /pagination\.ts/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Search in files" })).toBeInTheDocument();
  });

  it("does not search for nothing", async () => {
    const calls = spyCalls(env);
    await openSearch();
    expect(screen.getByText("Search the whole project")).toBeInTheDocument();
    expect(calls.of("files.grep")).toHaveLength(0);
  });
});
