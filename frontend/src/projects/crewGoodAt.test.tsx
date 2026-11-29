// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CrewInfo, CrewMember, CrewModel, Judged } from "@/api/projects";

import { CrewPicker } from "./crew";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const judged: Judged = { ok: true, why: null, code: null, name: "x", tools: "yes", context: 128000, price: { input_micros_per_mtok: 1_000_000, output_micros_per_mtok: 2_000_000 } };
const model = (id: string, name: string): CrewModel => ({
  provider_id: "p",
  provider_name: "OpenRouter",
  model_id: id,
  name,
  context: 128000,
  tools: "yes",
  price: judged.price,
  roles: { builder: judged, adviser: judged },
});
const INFO: CrewInfo = {
  members: [],
  has_crew: false,
  roles: ["orchestrator", "builder", "scout", "reviewer", "adviser"],
  tool_roles: ["orchestrator", "builder", "scout", "reviewer"],
  models: [model("anthropic/claude-sonnet", "Claude Sonnet"), model("google/gemini-3-pro", "Gemini 3 Pro")],
  suggestion: [
    { role: "orchestrator", fallback: false, provider_id: "p", model_id: "anthropic/claude-sonnet", note: "", good_at: "" },
    { role: "builder", fallback: false, provider_id: "p", model_id: "google/gemini-3-pro", note: "", good_at: "" },
  ],
  scores: [],
  max_at_once: 4,
};

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

async function open(onSave: (m: CrewMember[]) => void) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<CrewPicker info={INFO} busy={false} error={null} onSave={onSave} onCancel={() => undefined} />));
  return host;
}

const save = async (el: HTMLElement) => act(async () => (el.querySelector('[data-testid="crew-save"]') as HTMLButtonElement).click());
const geminiInput = (el: HTMLElement) => el.querySelector<HTMLInputElement>('input[id="good-at-p|google/gemini-3-pro"]');

describe("the Good at field in the crew picker", () => {
  it("never saves a starting idea the owner didn't take", async () => {
    const onSave = vi.fn();
    const el = await open(onSave);
    expect(geminiInput(el)?.value).toBe("");
    expect(geminiInput(el)?.placeholder).toBe("For example: creative writing, long documents");
    await save(el);
    const sent = onSave.mock.calls[0][0] as CrewMember[];
    expect(sent.map((m) => m.good_at)).toEqual(["", ""]);
  });

  it("fills the idea with one click, and the owner's words are what is saved", async () => {
    const onSave = vi.fn();
    const el = await open(onSave);
    const ideas = [...el.querySelectorAll<HTMLButtonElement>('[data-testid="good-at-idea"]')];
    const gemini = ideas.find((b) => b.textContent?.includes("creative writing, long documents"));
    expect(gemini).toBeTruthy();
    await act(async () => gemini?.click());
    expect(geminiInput(el)?.value).toBe("creative writing, long documents");
    // The button goes once the field has words in it.
    expect([...el.querySelectorAll('[data-testid="good-at-idea"]')].some((b) => b.textContent?.includes("creative writing"))).toBe(false);
    await save(el);
    const sent = onSave.mock.calls[0][0] as CrewMember[];
    expect(sent.find((m) => m.model_id === "google/gemini-3-pro")?.good_at).toBe("creative writing, long documents");
    expect(sent.find((m) => m.model_id === "anthropic/claude-sonnet")?.good_at).toBe("");
  });
});
