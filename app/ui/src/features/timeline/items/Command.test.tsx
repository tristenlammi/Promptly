import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { Item } from "@/protocol";
import { TooltipProvider } from "@/components/ui";
import { useThreadDetailStore } from "@/stores/threadDetail";
import { Command } from "./Command";

const base = { thread_id: "t-cmd", turn_id: "turn", created_at: 0, completed_at: null, parent_id: null };

function command(status: Item["status"]): Item {
  return {
    ...base,
    id: "c1",
    seq: 1,
    status,
    kind: { type: "command", command: "npm test", cwd: null, output: "", exit_code: null, duration_ms: null },
  };
}

function seed(items: Item[]) {
  useThreadDetailStore.setState((s) => ({
    details: {
      ...s.details,
      "t-cmd": {
        status: "ready",
        error: null,
        data: { itemIds: items.map((i) => i.id), rootIds: items.map((i) => i.id), items: Object.fromEntries(items.map((i) => [i.id, i])) },
      },
    },
  }) as never);
}

describe("Command row", () => {
  beforeEach(() => seed([]));

  it("says a command is waiting for a yes, not running, while its approval is open", () => {
    const cmd = command("in_progress");
    const ask: Item = {
      ...base,
      id: "a1",
      seq: 2,
      status: "in_progress",
      kind: { type: "approval", request_id: "r1", decision: null, request: { type: "command", command: "npm test", cwd: null, reason: null } },
    };
    seed([cmd, ask]);
    render(<TooltipProvider><Command item={cmd} /></TooltipProvider>);
    expect(screen.getByText("Waiting for your yes")).toBeInTheDocument();
  });

  it("reads as running once nothing is waiting on the person", () => {
    const cmd = command("in_progress");
    seed([cmd]);
    render(<TooltipProvider><Command item={cmd} /></TooltipProvider>);
    expect(screen.queryByText("Waiting for your yes")).not.toBeInTheDocument();
  });

  it("does not match an approval for a different command", () => {
    const cmd = command("in_progress");
    const ask: Item = {
      ...base,
      id: "a1",
      seq: 2,
      status: "in_progress",
      kind: { type: "approval", request_id: "r1", decision: null, request: { type: "command", command: "rm -rf build", cwd: null, reason: null } },
    };
    seed([cmd, ask]);
    render(<TooltipProvider><Command item={cmd} /></TooltipProvider>);
    expect(screen.queryByText("Waiting for your yes")).not.toBeInTheDocument();
  });
});
