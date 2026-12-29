// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import { ToolActivityCard, type ActivityStep } from "./ToolActivityCard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => act(() => root?.unmount()));

const step = (name: string, summary?: string, more: Partial<ActivityStep> = {}): ActivityStep => ({
  id: `${name}-${summary}`,
  name,
  status: "ok",
  meta: summary ? { summary } : null,
  ...more,
});

async function show(steps: ActivityStep[], streaming = false): Promise<HTMLElement> {
  const at = document.createElement("div");
  root = createRoot(at);
  await act(async () =>
    root?.render(
      <MemoryRouter>
        <ToolActivityCard steps={steps} streaming={streaming} />
      </MemoryRouter>,
    ),
  );
  return at;
}

const headline = (at: HTMLElement) => at.querySelector("button")?.textContent;

describe("what the assistant did", () => {
  it("is said in the tools' own words", async () => {
    const at = await show([step("calendar_change_event", "Moved Dentist"), step("tell_person", "Told Sam")]);
    expect(headline(at)).toContain("Moved Dentist and told Sam");
  });

  it("looking things up isn't listed one by one, a long list is counted", async () => {
    const at = await show([
      step("my_day"),
      step("read_item"),
      ...["Milk", "Eggs", "Bread", "Tea"].map((x) => step("use_item", `Added ${x}`)),
    ]);
    expect(headline(at)).toContain(
      "Looked at your day, looked in your apps, saved to your apps, added Milk, added Eggs and added Bread",
    );
  });

  it("a change that waits for a yes isn't told as done", async () => {
    const at = await show([step("tell_person", "Told Sam", { meta: { summary: "Told Sam", approval: "pending" } })]);
    expect(headline(at)).toContain("Waiting for your approval");
    expect(at.textContent).not.toContain("Told Sam");
  });

  it("each step says what it did, or what it tried", async () => {
    const at = await show([step("my_tasks", "Finished Pay the rego"), step("tell_person", undefined, { status: "error", error: "No one called Zed." })]);
    act(() => at.querySelector("button")?.click());
    expect(at.textContent?.split("Finished Pay the rego")).toHaveLength(3);
    expect(at.textContent).toContain("Passing it on");
    expect(at.textContent).toContain("No one called Zed.");
  });

  it("while it works it says what it's doing", async () => {
    const at = await show([step("calendar_change_event", undefined, { status: "pending" })], true);
    expect(at.textContent).toContain("Changing your calendar");
  });
});
