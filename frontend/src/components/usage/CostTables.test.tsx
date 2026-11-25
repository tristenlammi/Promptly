import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AnalyticsModelRow, AnalyticsSourceRow } from "@/api/types";
import { effectiveLabel } from "@/components/admin/CostSettingsPanel";
import { formatApprox, formatUsd, rateNote } from "@/utils/currency";

import { CostCell, CostNotes, ModelCostTable, SourceCostTable } from "./CostTables";
import { costLabel, costNotes, headlineCost, sourceName } from "./costLabels";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("money formatting", () => {
  it("shows US dollars, with enough decimals for tiny amounts", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(null)).toBe("$0.00");
    expect(formatUsd(0.00123)).toBe("$0.0012");
    expect(formatUsd(0.123)).toBe("$0.123");
    expect(formatUsd(12.346)).toBe("$12.35");
  });

  it("has no built-in exchange rate: a second currency only with an admin-set rate", () => {
    expect(formatApprox(2, null)).toBeNull();
    expect(formatApprox(2, { currency: null, rate: null })).toBeNull();
    expect(formatApprox(2, { currency: "AUD", rate: null })).toBeNull();
    expect(formatApprox(2, { currency: "AUD", rate: 1.5 })).toBe("≈ AUD 3.00");
    expect(rateNote({ currency: "AUD", rate: 1.5 })).toContain("set by your admin");
    expect(rateNote(null)).toBeNull();
  });
});

describe("costLabel", () => {
  it("a reported cost is a plain figure", () => {
    const l = costLabel({ cost_usd_window: 1.5, cost_kind: "reported" });
    expect(l.text).toBe("$1.50");
    expect(l.title).toContain("Reported by the provider");
  });

  it("an estimate is marked as one, in the cell and in the explanation", () => {
    const l = costLabel({ cost_usd_window: 3, cost_kind: "estimated", estimated_cost_usd_window: 3 });
    expect(l.text).toBe("~$3.00 est.");
    expect(l.title).toContain("An estimate");
    expect(l.title).toContain("provider's bill is the real figure");
  });

  it("a part-estimate says how much of it is estimated", () => {
    const l = costLabel({ cost_usd_window: 3, cost_kind: "estimated", estimated_cost_usd_window: 1 });
    expect(l.title).toContain("$1.00 of this is");
  });

  it("unknown is never shown as zero", () => {
    const l = costLabel({ cost_usd_window: 0, cost_kind: "unknown", unknown_cost_calls_window: 4 });
    expect(l.text).toBe("Unknown");
    expect(l.text).not.toContain("$0");
    expect(l.title).toContain("not counted as zero");
  });

  it("free is its own thing, not unknown and not an estimate of $0", () => {
    expect(costLabel({ cost_usd_window: 0, cost_kind: "free" }).text).toBe("Free");
  });

  it("a known figure with some unknown calls on top says so", () => {
    const l = costLabel({ cost_usd_window: 2, cost_kind: "reported", unknown_cost_calls_window: 3 });
    expect(l.text).toBe("$2.00 + unknown");
    expect(l.title).toContain("3 calls with no known cost");
  });

  it("rows from an older server (no kind) read as reported", () => {
    expect(costLabel({ cost_usd_window: 1 }).kind).toBe("reported");
  });
});

const models: AnalyticsModelRow[] = [
  { model_id: "or/claude", messages_window: 3, calls_window: 9, prompt_tokens_window: 1000, completion_tokens_window: 200, cost_usd_window: 0.42, cost_kind: "reported" },
  { model_id: "gpt-direct", messages_window: 1, calls_window: 2, prompt_tokens_window: 500, completion_tokens_window: 50, cost_usd_window: 1.2, cost_kind: "estimated", estimated_cost_usd_window: 1.2 },
  { model_id: "mystery", messages_window: 0, calls_window: 4, prompt_tokens_window: 90, completion_tokens_window: 10, cost_usd_window: 0, cost_kind: "unknown", unknown_cost_calls_window: 4 },
  { model_id: "llama-local", messages_window: 0, calls_window: 7, prompt_tokens_window: 70, completion_tokens_window: 7, cost_usd_window: 0, cost_kind: "free" },
];

describe("ModelCostTable", () => {
  const html = renderToStaticMarkup(
    <ModelCostTable rows={models} nameOf={(id) => (id === "or/claude" ? "Claude" : undefined)} />
  );

  it("labels each model's cost by its kind", () => {
    const t = text(html);
    expect(t).toContain("Claude 9 1,200 $0.420");
    expect(t).toContain("gpt-direct 2 550 ~$1.20 est.");
    expect(t).toContain("mystery 4 100 Unknown");
    expect(t).toContain("llama-local 7 77 Free");
  });

  it("counts every call, not only chat messages", () => {
    expect(text(html)).toContain("Calls");
    expect(text(html)).not.toContain("Msgs");
  });

  it("no longer claims every figure is an estimate from list pricing", () => {
    expect(html).not.toContain("Estimated from provider list pricing");
    expect(html).not.toContain("AUD");
    expect(html).toContain("Cost (USD)");
    expect(html).toContain("Unknown means there was nothing to work a cost out from");
  });

  it("marks the kind on the cell for styling and tests", () => {
    expect(html.match(/data-cost-kind="unknown"/g)?.length).toBe(1);
    expect(html.match(/data-cost-kind="estimated"/g)?.length).toBe(1);
  });
});

describe("SourceCostTable", () => {
  const rows: AnalyticsSourceRow[] = [
    { source: "agent", calls_window: 6, prompt_tokens_window: 900, completion_tokens_window: 100, cost_usd_window: 0.5, cost_kind: "reported" },
    { source: "embedding", calls_window: 40, prompt_tokens_window: 20000, completion_tokens_window: 0, cost_usd_window: 0, cost_kind: "unknown", unknown_cost_calls_window: 40 },
    { source: "something_new", calls_window: 1, prompt_tokens_window: 1, completion_tokens_window: 1, cost_usd_window: 0, cost_kind: "free" },
  ];
  const t = text(renderToStaticMarkup(<SourceCostTable rows={rows} />));

  it("names features in plain words and falls back to the raw name", () => {
    expect(t).toContain("Helper agents 6 1,000 $0.500");
    expect(t).toContain("Search indexing (embeddings) 40 20,000 Unknown");
    expect(t).toContain("something_new 1 2 Free");
    expect(sourceName("mail_triage")).toBe("Sorting mail");
  });
});

describe("CostCell with a second currency", () => {
  it("puts the approximate figure and where the rate came from in the explanation", () => {
    const html = renderToStaticMarkup(
      <CostCell row={{ cost_usd_window: 2, cost_kind: "reported" }} display={{ currency: "AUD", rate: 1.5 }} />
    );
    expect(html).toContain("≈ AUD 3.00");
    expect(html).toContain("set by your admin");
    expect(text(html)).toBe("$2.00");
  });

  it("never converts an unknown cost", () => {
    const html = renderToStaticMarkup(
      <CostCell row={{ cost_usd_window: 0, cost_kind: "unknown" }} display={{ currency: "AUD", rate: 1.5 }} />
    );
    expect(html).not.toContain("≈");
  });
});

describe("cost notes", () => {
  const base = { cost_usd_window: 5, window_days: 30 };

  it("says nothing when every cost was reported and the ledger covers the window", () => {
    expect(costNotes({ ...base, ledger_since: "2020-01-01T00:00:00Z" })).toEqual([]);
    expect(renderToStaticMarkup(<CostNotes summary={base} />)).toBe("");
  });

  it("says how much is an estimate", () => {
    expect(costNotes({ ...base, estimated_cost_usd_window: 5 })[0]).toBe(
      "This cost is an estimate (tokens x the price on file), not a bill."
    );
    expect(costNotes({ ...base, estimated_cost_usd_window: 2 })[0]).toContain("$2.00 of this cost is an estimate");
  });

  it("says when calls with an unknown cost are missing from the total", () => {
    expect(costNotes({ ...base, unknown_cost_calls_window: 1 })[0]).toContain("1 call had no known cost and is not in the total");
    expect(costNotes({ ...base, unknown_cost_calls_window: 12 })[0]).toContain("12 calls had no known cost and are not in the total");
  });

  it("says where the detailed history starts when the window reaches back before it", () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const notes = costNotes({ ...base, ledger_since: yesterday });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("only costs the provider reported were recorded");
  });

  it("explains the second currency when one is set", () => {
    const html = renderToStaticMarkup(<CostNotes summary={base} display={{ currency: "AUD", rate: 1.52 }} />);
    expect(text(html)).toContain("1 USD = 1.52 AUD, a rate set by your admin, not a live one.");
  });
});

describe("headline cost", () => {
  it("is Unknown, not $0.00, when nothing in the window has a known cost", () => {
    expect(headlineCost({ cost_usd_window: 0, unknown_cost_calls_window: 2 })).toBe("Unknown");
  });
  it("is a plain or estimated figure otherwise", () => {
    expect(headlineCost({ cost_usd_window: 0 })).toBe("$0.00");
    expect(headlineCost({ cost_usd_window: 1.5, unknown_cost_calls_window: 2 })).toBe("$1.50");
    expect(headlineCost({ cost_usd_window: 1.5, estimated_cost_usd_window: 0.5 })).toBe("~$1.50");
  });
});

describe("model prices admin table", () => {
  it("says in plain words how each model is priced", () => {
    expect(effectiveLabel({ effective: "unknown" })).toBe("No price: cost unknown");
    expect(effectiveLabel({ effective: "manual" })).toBe("Your price");
    expect(effectiveLabel({ effective: "catalog" })).toBe("Provider's list");
    expect(effectiveLabel({ effective: "reported" })).toBe("Reported per reply");
    expect(effectiveLabel({ effective: "free" })).toBe("Free");
  });
});
