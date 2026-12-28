import { describe, expect, it } from "vitest";
import type { ApprovalRequest } from "@/protocol";
import { commandSummary, requestSummary, requestTitle } from "./summary";

describe("a command in one line", () => {
  it("is itself when it is one line", () => {
    expect(commandSummary("npm test")).toBe("npm test");
  });

  it("names every command of several, so a yes is to all of them", () => {
    const command = "cat > web/index.html <<'EOF'\n<!doctype html>\n<h1>Shop</h1>\nEOF\nnpx --yes http-server web -p 8787 &\nsleep 2";
    const said = commandSummary(command);
    expect(said).toContain("cat > web/index.html <<'EOF' (2 lines of text)");
    expect(said).toContain("npx --yes http-server web -p 8787 &");
    expect(said).toContain("sleep 2");
    expect(said).toContain("(3 commands)");
    // The text fed to a command is not shown as if it were run.
    expect(said).not.toContain("<h1>Shop</h1>");
  });

  it("does not take a command hidden after a here-document for its text", () => {
    expect(commandSummary("cat <<EOF\nhello\nEOF\nrm -rf build")).toContain("rm -rf build");
    // An unfinished here-document swallows the rest, and says how much.
    expect(commandSummary("cat <<EOF\none\ntwo")).toBe("cat <<EOF (2 lines of text)");
  });
});

it("asks about the person's own Promptly in its server's words", () => {
  const r = (server: string): ApprovalRequest => ({ type: "tool", name: "use_item", server, input: {}, reason: "Log soup to Dinner?\nIn My food." });
  expect(requestTitle(r("promptly-apps"))).toBe("Log soup to Dinner?");
  expect(requestSummary(r("promptly-apps"))).toBe("Log soup to Dinner");
  // Nobody else gets to put words of its own there.
  expect(requestTitle(r("other"))).toBe("Use other · use_item?");
});
