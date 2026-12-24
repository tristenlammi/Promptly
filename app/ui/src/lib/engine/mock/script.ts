import type { FileDiff, InputPart } from "@/protocol";
import { fileDiff, type VFile } from "./patch";
import { TurnFailed, type TurnIO } from "./turnio";
import { isIgnored } from "./workspace";

/** What the person asked, as plain text. */
export function inputText(parts: InputPart[]): string {
  return parts
    .map((p) => (p.type === "text" ? p.text : p.type === "mention" ? `@${p.path}` : "[image]"))
    .join(" ")
    .trim();
}

/** The scripted agent: what one turn does, given what was asked. */
export async function runScript(io: TurnIO, parts: InputPart[], turnNumber: number): Promise<void> {
  const text = inputText(parts);
  const lower = text.toLowerCase();
  const ws = io.rec.workspace;

  if (io.rec.thread.mode === "plan") return planTurn(io, text);
  // With a team, "plan" gets the team's plan: steps for the helpers, for the person to edit.
  if (/\bplan\b/.test(lower) && io.team.length > 0) return teamPlanTurn(io, text);

  await io.say(`The person asked: "${short(text, 80)}". I'll read the relevant files, check how things are wired, run the checks, then make the smallest change that does it.`, "reasoning");
  await io.say("Let me look around first.");

  const readable = [...ws.working.entries()].filter(([p, f]) => f.kind === "text" && !isIgnored(p)).map(([p]) => p);
  io.done({ type: "file_read", paths: readable.slice(0, 3) });
  await io.sleep(300);
  const query = lower.match(/[a-z]{5,}/g)?.[0] ?? "invoice";
  io.done({ type: "search", query, path: "src", summary: `${2 + (turnNumber % 4)} matches in ${1 + (turnNumber % 3)} files` });
  await io.sleep(300);

  if (/\bcrash\b/.test(lower)) {
    await io.say("Starting on it. First I'll", "assistant_message");
    throw new TurnFailed("The agent stopped unexpectedly.");
  }

  let choice: string | null = null;
  if (lower.includes("ask")) {
    const answers = await io.question([
      { id: "approach", header: "Approach", text: "Which way should I go?", options: [{ label: "Smallest change", description: "Touch as little as possible" }, { label: "Refactor first", description: "Clean up, then change" }], multi_select: false },
      { id: "notes", header: "Anything else", text: "Anything I should know before I start?", options: [], multi_select: false },
    ]);
    choice = answers.find((a) => a.question_id === "approach")?.values[0] ?? null;
    await io.say(choice ? `Thanks. Going with **${choice}**.` : "Thanks, noted.");
  }

  // `fail` (the mock's own word) and `error` (the fake provider's) both fail the turn.
  const fail = lower.includes("fail") || /\berror\b/.test(lower);
  const askAlways = /\bapprove\b/.test(lower);
  const command = ws.working.has("package.json") ? "npm test" : ws.working.has("Cargo.toml") ? "cargo test" : "ls -la";
  if (await allowed(io, { type: "command", command, cwd: ws.root, reason: "Run the checks before changing anything" }, askAlways)) {
    const item = io.start({ type: "command", command, cwd: ws.root, output: "", exit_code: null, duration_ms: null });
    const started = Date.now();
    await io.stream(item, "output", commandOutput(command, fail, lower.includes("slow")), { perLine: true });
    if (item.kind.type === "command") {
      item.kind.exit_code = fail ? 1 : 0;
      item.kind.duration_ms = Date.now() - started + 1200;
    }
    io.finish(item, fail ? "failed" : "completed");
    if (fail) {
      io.done({ type: "error", message: "The tests failed, and the failure is outside what I was asked to change. Stopping here." });
      throw new TurnFailed("The tests failed.");
    }
  } else {
    await io.say("Okay, I won't run it. I'll go on without the test results.");
  }

  const changes = plannedChanges(ws.working, text, turnNumber);
  let changed: FileDiff[] = [];
  if (await allowed(io, { type: "file_change", changes: changes.map((c) => c.diff), reason: "Make the change" }, askAlways)) {
    const item = io.start({ type: "file_change", changes: [] });
    await io.sleep(600);
    for (const c of changes) ws.write(c.path, c.after);
    changed = changes.map((c) => c.diff);
    if (item.kind.type === "file_change") item.kind.changes = changed;
    io.finish(item);
    io.workspaceChanged(changed.map((c) => c.path));
  } else {
    await io.say("Understood, I left the files as they were.");
  }

  io.done({ type: "todos", entries: [
    { text: "Read the code", status: "done" },
    { text: "Run the checks", status: "done" },
    { text: "Make the change", status: changed.length > 0 ? "done" : "pending" },
  ] });

  await io.say(finalMessage(text, changed, choice));
}

async function planTurn(io: TurnIO, text: string): Promise<void> {
  await io.say("Plan mode: read only, then write a plan for the person to approve.", "reasoning");
  const plan = `# Plan: ${short(text, 60)}

## Steps
1. Read the code that is involved and note what depends on it.
2. Write the change behind the smallest interface that works.
3. Add tests for the edge cases (empty input, the last page, errors).
4. Run the checks and summarise what changed.

## Risks
- Behaviour other screens rely on may shift; I'll list anything that does.
`;
  const item = io.start({ type: "plan", markdown: "" });
  await io.stream(item, "text", plan);
  io.finish(item);
  const decision = await io.approval({ type: "plan", markdown: plan });
  if (decision.type === "deny") {
    await io.say(decision.message ? `Understood: ${decision.message}` : "Okay, I'll leave the plan as it is. Tell me what to change.");
    return;
  }
  io.rec.thread.mode = "build";
  io.emitThread();
  io.done({ type: "notice", text: "Switched to Build mode." });
  await io.say("Plan approved. Send a message when you want me to start building it.");
}

/** An orchestrator's plan: who does what, and what waits for what. It is answered through `team.plan_answer`. */
async function teamPlanTurn(io: TurnIO, text: string): Promise<void> {
  const team = io.team;
  const who = (i: number) => team[i % team.length]!.name;
  const starts = io.plans === "hands_off";
  await io.say(starts ? "Here is how I am splitting this up. The first steps are under way." : "Here is how I would split this up. Change anything you like, then start it.");
  io.done({
    type: "team_plan",
    note: `For: ${short(text, 80)}`,
    steps: [
      { title: "Read the code that is involved", helper: who(0), effort: "low", after: [], detail: null },
      { title: "Write the tests for the new behaviour", helper: who(1), effort: null, after: [], detail: null },
      { title: "Make the change", helper: who(0), effort: null, after: [1], detail: "Behind the smallest interface that works." },
      { title: "Run the checks and sum up", helper: who(1), effort: null, after: [2, 3], detail: null },
    ],
    state: { state: starts ? "started" : "proposed" },
    limit: null,
  });
}

/**
 * Asks first when the thread's access says so (supervised: edits and commands; auto_edit:
 * commands only; full_access: never); with the word pprove it always asks. True when the
 * agent may go ahead.
 */
async function allowed(io: TurnIO, request: Parameters<TurnIO["approval"]>[0], always = false): Promise<boolean> {
  const access = io.rec.thread.access;
  if (!always) {
    if (access === "full_access" || io.rec.approveAll) return true;
    if (access === "auto_edit" && request.type !== "command") return true;
  }
  const d = await io.approval(request);
  if (d.type === "approve_for_thread" || d.type === "approve_for_team") io.rec.approveAll = true;
  return d.type !== "deny";
}

function plannedChanges(files: Map<string, VFile>, text: string, n: number): { path: string; after: VFile; diff: FileDiff }[] {
  const out: { path: string; after: VFile; diff: FileDiff }[] = [];
  const target = ["src/components/InvoiceTable.tsx", "src/main.rs", "README.md"].find((p) => files.get(p)?.kind === "text");
  if (target) {
    const before = files.get(target);
    if (before && before.kind === "text") {
      const line = target.endsWith(".md") ? `\n_Updated by the agent (turn ${n})._\n` : `\n// Reviewed by the agent (turn ${n}).\n`;
      const after: VFile = { kind: "text", text: before.text + line };
      const diff = fileDiff(target, before, after);
      if (diff) out.push({ path: target, after, diff });
    }
  }
  const notesPath = "docs/agent-notes.md";
  const notes = files.get(notesPath);
  const notesText = notes && notes.kind === "text" ? notes.text : "# Agent notes\n\n";
  const after: VFile = { kind: "text", text: `${notesText}- Turn ${n}: ${short(text, 70)}\n` };
  const diff = fileDiff(notesPath, notes, after);
  if (diff) out.push({ path: notesPath, after, diff });
  return out;
}

function commandOutput(command: string, fail: boolean, slow: boolean): string {
  const lines = [`$ ${command}`, ""];
  const count = slow ? 120 : 10;
  for (let i = 1; i <= count; i++) lines.push(`  ✓ check ${i} of ${count} ${["parses input", "keeps order", "handles empty", "formats output"][i % 4]} (${i % 7}ms)`);
  if (fail) lines.push("", "  ✗ invoices › paginates the last page", "    expected 12 rows, received 0", "", "1 failed, " + (count - 1) + " passed");
  else lines.push("", `${count} passed`);
  return lines.join("\n") + "\n";
}

function finalMessage(text: string, changed: FileDiff[], choice: string | null): string {
  const list = changed.map((c) => `- \`${c.path}\` (${c.change}, +${c.added} −${c.removed})`).join("\n");
  return `Done with **${short(text, 60)}**.${choice ? ` I went with *${choice}*.` : ""}

${changed.length > 0 ? `### What changed\n\n${list}\n` : "Nothing was changed on disk."}

\`\`\`ts
// The change, in short
export const reviewed = true;
\`\`\`

Run the tests again with \`npm test\` if you want to double-check.`;
}

function short(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
}
