import type { FileDiff, Helper, Item, Thread, ThreadStatus, Turn, VariantPicture } from "@/protocol";
import { MINUTE } from "../ids";
import { fileDiff, type VFile } from "../patch";
import type { CheckpointRecord, MockState } from "../state";
import type { FileMap } from "../workspace";
import { TimelineBuilder, usage } from "./builder";
import { LINT_OUTPUT, longTestOutput, ORIENTATION_MD, PLAN_MD, SUMMARY_MD } from "./showcaseText";

const t = (text: string): VFile => ({ kind: "text", text });

/** Real diffs of an added, a deleted, a renamed and a modified file. */
function showcaseChanges(): FileDiff[] {
  const oldFormat = `export function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(amount / 100);
}
`;
  const newFormat = `export function formatMoney(amount: number, currency = "USD"): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(amount / 100);
}
`;
  const changes = [
    fileDiff(
      "src/lib/date.ts",
      undefined,
      t(`/** Formats a time as YYYY-MM-DD in UTC, whatever the machine's time zone. */
export function formatDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return \`\${d.getUTCFullYear()}-\${pad(d.getUTCMonth() + 1)}-\${pad(d.getUTCDate())}\`;
}
`),
    ),
    fileDiff(
      "src/legacy/oldTable.tsx",
      t(`// The table before InvoiceTable. Not used anywhere.
export function OldTable() {
  return <table className="old" />;
}
`),
      undefined,
    ),
    fileDiff("src/lib/format.ts", t(oldFormat), t(newFormat), { oldPath: "src/utils/format.ts" }),
    fileDiff(
      "src/components/InvoiceTable.tsx",
      t(`import { useState } from "react";

export function InvoiceTable({ invoices }: Props) {
  const [sort, setSort] = useState<"date" | "amount">("date");
  const rows = [...invoices].sort((a, b) =>
    sort === "date" ? b.issuedAt - a.issuedAt : b.amount - a.amount,
  );
  return <Table rows={rows} onSort={setSort} />;
}
`),
      t(`import { useMemo, useState } from "react";

export function InvoiceTable({ invoices }: Props) {
  const [sort, setSort] = useState<"date" | "amount">("date");
  const rows = useMemo(
    () =>
      [...invoices].sort((a, b) =>
        sort === "date" ? b.issuedAt - a.issuedAt : b.amount - a.amount,
      ),
    [invoices, sort],
  );
  return <Table rows={rows} onSort={setSort} />;
}
`),
    ),
    { path: "public/logo.png", change: "modified", added: 0, removed: 0, binary: true, patch: null } satisfies FileDiff,
  ];
  return changes.filter((c): c is FileDiff => c !== null);
}

export interface SeededTimeline {
  turns: Turn[];
  items: Item[];
  nextSeq: number;
  checkpoints: CheckpointRecord[];
  lastTime: number;
}

/**
 * The showcase thread: every kind of item, over four turns. The last turn is still running and
 * waits on four open approvals (one of each kind) and an open question.
 */
export function buildShowcase(threadId: string, startAt: number, before: FileMap, after: FileMap): SeededTimeline {
  const b = new TimelineBuilder(threadId, startAt);
  const checkpoints: CheckpointRecord[] = [];
  const cp = (n: number, phase: "before" | "after", turnId: string, files: FileMap, at: number) => {
    const id = `${threadId}-cp${n}`;
    checkpoints.push({ checkpoint: { id, thread_id: threadId, turn_id: turnId, label: `${phase === "before" ? "Before" : "After"} turn ${Math.ceil(n / 2)}`, created_at: at }, files, phase });
    return id;
  };
  const changes = showcaseChanges();

  // Turn 1: orientation. Text, a mention and a picture; reads, a search, the web; rich markdown.
  let turn = b.begin({ before: `${threadId}-cp1`, after: `${threadId}-cp2` });
  cp(1, "before", turn, before, startAt);
  b.add({
    type: "user_message",
    parts: [
      { type: "text", text: "Can you get me oriented in this codebase? Start with the app entry point. Here is what the page looks like now:" },
      { type: "mention", path: "src/App.tsx" },
      { type: "image", path: "/home/sam/.local/share/promptly/attachments/screenshot-invoices.png", mime: "image/png" },
    ],
  });
  b.think("The person wants a map of the project. I'll read the entry points and the data layer first, then look for where invoices are fetched, and check how TanStack does pagination in case they want it next.");
  b.add({ type: "file_read", paths: ["src/App.tsx", "src/main.tsx", "package.json", "src/lib/api.ts"] });
  b.add({ type: "search", query: "useInvoices", path: "src", summary: "4 matches in 3 files" });
  b.add({ type: "web", query: "tanstack table pagination server side", url: null, summary: "Found the pagination guide and two examples." });
  b.add({ type: "web", query: null, url: "https://tanstack.com/table/latest/docs/guide/pagination", summary: "Server-side pagination: keep pageIndex and pageSize in state and pass rowCount." });
  b.say(ORIENTATION_MD);
  b.add({ type: "notice", text: "The conversation was compacted to free up context (142k → 38k tokens)." });
  b.end("completed", usage(38_000, 0.41));
  cp(2, "after", turn, before, b.lastTime);

  // Turn 2: work. Todos, commands (long and failing), file changes, tools, a sub-agent, decided approvals.
  turn = b.begin({ before: `${threadId}-cp3`, after: `${threadId}-cp4` });
  cp(3, "before", turn, before, b.lastTime);
  b.user("Run the tests and the linter, and fix what fails. Ask before running anything unusual.");
  b.add({ type: "todos", entries: [
    { text: "Run the test suite", status: "done" },
    { text: "Run the linter", status: "done" },
    { text: "Fix the time-zone bug in formatDate", status: "done" },
    { text: "Move format helpers into src/lib", status: "in_progress" },
    { text: "Remove the unused legacy table", status: "pending" },
  ] });
  b.add({ type: "approval", request_id: "req-cmd-1", request: { type: "command", command: "npm test", cwd: "/home/sam/code/acme-web", reason: "Run the unit tests" }, decision: { type: "approve" } });
  b.add({ type: "command", command: "npm test", cwd: "/home/sam/code/acme-web", output: longTestOutput(), exit_code: 0, duration_ms: 2_310 });
  b.add({ type: "command", command: "npm run lint", cwd: "/home/sam/code/acme-web", output: LINT_OUTPUT, exit_code: 1, duration_ms: 4_870 }, { status: "failed" });
  b.add({ type: "error", message: "The linter found 1 error. I'll fix what I can and leave the rest for you." });
  const sub = b.add({ type: "sub_agent", name: "test-investigator", prompt: "Find out why tests/format.test.ts fails on some machines and not others. Report the cause; do not edit files.", model: "claude-haiku-5-5", summary: "formatDate uses the local time zone; the test expects UTC. Machines west of UTC get the previous day." });
  b.add({ type: "file_read", paths: ["src/lib/format.ts", "tests/format.test.ts"] }, { parentId: sub.id });
  b.add({ type: "command", command: "TZ=America/Los_Angeles npx vitest run tests/format.test.ts", cwd: "/home/sam/code/acme-web", output: " FAIL  tests/format.test.ts > date\nAssertionError: expected '1969-12-31' to be '1970-01-01'\n", exit_code: 1, duration_ms: 1_204 }, { parentId: sub.id, status: "failed" });
  b.add({ type: "assistant_message", text: "Found it: `formatDate` calls `toISOString()` on a local date in one path and `toLocaleDateString()` in another." }, { parentId: sub.id });
  b.add({ type: "approval", request_id: "req-fc-1", request: { type: "file_change", changes, reason: "Fix the date bug and tidy the helpers" }, decision: { type: "approve_for_thread" } });
  b.add({ type: "file_change", changes });
  b.add({ type: "tool", name: "format_code", server: null, title: "Formatting 3 files with Prettier", input: { files: ["src/lib/date.ts", "src/lib/format.ts", "src/components/InvoiceTable.tsx"], write: true }, output: "src/lib/date.ts 12ms\nsrc/lib/format.ts 4ms\nsrc/components/InvoiceTable.tsx 9ms (unchanged)" });
  b.add({ type: "tool", name: "query", server: "postgres", title: "Count invoices per currency", input: { sql: "select currency, count(*) from invoices group by currency order by 2 desc" }, output: " currency | count\n----------+-------\n USD      |  1184\n EUR      |   102\n GBP      |    26\n(3 rows)" });
  b.add({ type: "approval", request_id: "req-tool-1", request: { type: "tool", name: "deploy_preview", server: "vercel", input: { branch: "fix/date-utc" }, reason: "Deploy a preview so you can check the table" }, decision: { type: "deny", message: "No deploys from here, please. I'll push the branch myself." } }, { status: "cancelled" });
  b.add({ type: "question", request_id: "req-q-1", questions: [{ id: "q1", text: "Should the date column show the customer's time zone or UTC?", header: "Dates", options: [{ label: "UTC", description: "Same for everyone" }, { label: "Customer's zone", description: "Needs the zone on each customer" }], multi_select: false }], answers: [{ question_id: "q1", values: ["UTC"] }] });
  b.say(SUMMARY_MD);
  b.end("completed", usage(61_500, 0.97));
  cp(4, "after", turn, after, b.lastTime);

  // Turn 3: plan mode. A plan and its approval.
  turn = b.begin({ before: `${threadId}-cp5`, after: `${threadId}-cp6` });
  cp(5, "before", turn, after, b.lastTime);
  b.user("Plan the pagination work before touching anything.");
  b.think("Plan mode: I should only read and write a plan. The API, the table, URL state and tests are the parts.");
  b.add({ type: "plan", markdown: PLAN_MD });
  b.add({ type: "approval", request_id: "req-plan-1", request: { type: "plan", markdown: PLAN_MD }, decision: { type: "approve" } });
  b.add({ type: "notice", text: "Switched to Build mode." });
  b.end("completed", usage(70_200, 0.22));
  cp(6, "after", turn, after, b.lastTime);

  // Turn 4: still running, waiting on the person.
  turn = b.begin({ before: `${threadId}-cp7` });
  cp(7, "before", turn, after, b.lastTime);
  b.user("Go ahead and build it.");
  b.add({ type: "notice", text: "Model changed to Claude Opus." });
  b.think("Before writing I need a migration, a new dependency check and a decision on page size. I'll ask for each.");
  b.say("I have a few things to check with you before I go on.");
  b.add({ type: "approval", request_id: "req-open-cmd", request: { type: "command", command: "npm install @tanstack/react-table", cwd: "/home/sam/code/acme-web", reason: "Add the table library for pagination state" }, decision: null }, { status: "in_progress" });
  b.add({ type: "approval", request_id: "req-open-fc", request: { type: "file_change", changes: changes.slice(0, 1), reason: "Add the date helper the pagination footer uses" }, decision: null }, { status: "in_progress" });
  b.add({ type: "approval", request_id: "req-open-plan", request: { type: "plan", markdown: PLAN_MD.replace("50 invoices", "25 invoices") }, decision: null }, { status: "in_progress" });
  b.add({ type: "approval", request_id: "req-open-tool", request: { type: "tool", name: "execute_sql", server: "postgres", input: { sql: "create index concurrently invoices_issued_at on invoices (issued_at desc)" }, reason: "Add the index the paged query needs" }, decision: null }, { status: "in_progress" });
  b.add({ type: "question", request_id: "req-open-q", questions: [
    { id: "size", text: "How many invoices per page?", header: "Page size", options: [{ label: "25", description: null }, { label: "50", description: "Recommended" }, { label: "100", description: "Slower on phones" }], multi_select: false },
    { id: "controls", text: "Which controls should the footer have?", header: "Controls", options: [{ label: "Previous / Next", description: null }, { label: "Page numbers", description: null }, { label: "Jump to page", description: null }, { label: "Rows per page", description: null }], multi_select: true },
    { id: "empty", text: "What should the table say when there are no invoices?", header: "Empty state", options: [], multi_select: false },
  ], answers: null }, { status: "in_progress" });

  return { turns: b.turns, items: b.items, nextSeq: b.nextSeq, checkpoints, lastTime: b.lastTime };
}

/** The Main thread of the seeded team (in the notes project), and the plan it proposes. */
export const TEAM_MAIN_THREAD_ID = "t-notes-main";
export const TEAM_PLAN_ITEM_ID = "t-notes-main-plan";
/** The versions the Main thread's agent had made, and the helpers' chats that made them: two done, one still at it. */
export const TEAM_VARIANTS_ITEM_ID = "t-notes-main-versions";
export const TEAM_VARIANT_THREAD_IDS = ["t-notes-v-cards", "t-notes-v-list", "t-notes-v-timeline"] as const;
/** The helpers' threads under it: one working, one waiting for a yes, one finished and not yet read. */
export const TEAM_HELPER_THREAD_IDS = { working: "t-notes-h-collect", waiting: "t-notes-h-draft", finished: "t-notes-h-actions" } as const;

const SEED_TEAM: Helper[] = [
  { name: "researcher", provider_id: "claude", model: "claude-haiku-4-5", effort: null, description: "Reads and gathers: notes, files, what was said where.", instructions: "", own_copy: false },
  { name: "writer", provider_id: "claude", model: "claude-sonnet-4-5", effort: null, description: "Writes and edits prose.", instructions: "Plain words, short sentences.", own_copy: false },
];

/**
 * A team at work, so the orchestrator's side of the app can be seen: the project gets a team
 * and a Main thread whose agent has proposed a plan, with three helpers' threads under it in
 * different states. Of the project only `team` and `setup.main_thread` are touched.
 */
export function seedTeam(state: MockState, projectId: string, t: number): void {
  const project = state.projects.find((p) => p.id === projectId);
  const ws = state.projectWorkspaces.get(projectId);
  if (!project || !ws) return;
  project.team = SEED_TEAM;
  // Its plan is there to be changed, so it is one that waits.
  project.setup = { ...project.setup, plans: "fine_tune" };

  const put = (thread: Thread, b: TimelineBuilder) => {
    state.threads.set(thread.id, {
      thread,
      turns: b.turns,
      items: b.items,
      nextSeq: b.nextSeq,
      workspace: ws,
      checkpoints: [],
      approveAll: false,
      queued: [],
      running: null,
      pendingApprovals: new Map(),
      pendingQuestions: new Map(),
    });
  };
  const thread = (id: string, title: string, status: ThreadStatus, ageMinutes: number, patch: Partial<Thread> = {}): Thread => ({
    id,
    project_id: projectId,
    title,
    status,
    provider_id: "claude",
    model: "claude-opus-4-5",
    effort: null,
    mode: "build",
    access: "auto_edit",
    workspace: { kind: "local", path: ws.root, branch: ws.branch, base_branch: null },
    created_at: t - (ageMinutes + 6) * MINUTE,
    updated_at: t - ageMinutes * MINUTE,
    archived: false,
    unread: false,
    usage: null,
    preview: null,
    ...patch,
  });

  // Main: the orchestrator has handed out a first round and now proposes the next.
  const main = new TimelineBuilder(TEAM_MAIN_THREAD_ID, t - 30 * MINUTE);
  main.begin();
  main.user("Get the weekly review ready: what happened, what is still open, and a draft to send round.");
  main.say("I'll have the team gather the material first, then plan the write-up with you.");
  main.end("completed", usage(9_000, 0.05));
  main.begin();
  main.user("The review page looks dated. Show me a few ways it could look.");
  main.say("I'm having three versions made side by side. Compare the pictures, then choose one or ask for a mix.");
  const shots = (version: number): VariantPicture[] =>
    (["desktop", "phone"] as const).flatMap((size) =>
      (["light", "dark"] as const).map((theme) => ({ id: `notes-v${version}-${size}-${theme}`, size, theme, width: size === "desktop" ? 1280 : 390, height: size === "desktop" ? 800 : 844 })),
    );
  main.add(
    {
      type: "variants",
      brief: "Redesign the weekly review page: the week's summary first, then what is still open. Keep it calm and easy to scan on a phone.",
      options: [
        { run: TEAM_VARIANT_THREAD_IDS[0], helper: "writer", direction: "Cards, one per topic", state: "ready", note: "The summary sits in a wide card at the top, with three cards under it for notes, open items and decisions. On a phone the cards stack.", pictures: shots(1) },
        { run: TEAM_VARIANT_THREAD_IDS[1], helper: "researcher", direction: "A side column and a plain list", state: "ready", note: "The weeks are listed down the left and the open items are a plain list beside them. It is the densest of the three.", pictures: shots(2) },
        { run: TEAM_VARIANT_THREAD_IDS[2], helper: "writer", direction: "A timeline of the week", state: "working", note: null, pictures: [] },
      ],
      state: { state: "open" },
    },
    { id: TEAM_VARIANTS_ITEM_ID },
  );
  main.end("completed", usage(11_000, 0.07));
  main.begin();
  main.user("Go on, plan the write-up.");
  main.say("Here is how I would split it. Change anything you like, then start it.");
  main.add(
    {
      type: "team_plan",
      note: "The first two steps don't depend on each other, so they can run side by side.",
      steps: [
        { title: "Collect last week's meeting notes", helper: "researcher", effort: "low", after: [], detail: null },
        { title: "List the action items still open", helper: "researcher", effort: null, after: [], detail: "From the notes of the last four weeks." },
        { title: "Draft the weekly summary", helper: "writer", effort: null, after: [1, 2], detail: null },
        { title: "Tighten the draft to one page", helper: "writer", effort: "high", after: [3], detail: null },
      ],
      state: { state: "proposed" },
      limit: null,
    },
    { id: TEAM_PLAN_ITEM_ID },
  );
  main.end("completed", usage(14_000, 0.09));
  put(thread(TEAM_MAIN_THREAD_ID, "Main", "needs_you", 4, { unread: true, preview: "Here is how I would split it. Change anything you like, then start it." }), main);
  // Read with care: a project object from before `setup` existed has none.
  const setup = (project as Partial<Pick<typeof project, "setup">>).setup;
  if (setup) setup.main_thread = TEAM_MAIN_THREAD_ID;

  const helper = (id: string, name: string, task: string, status: ThreadStatus, ageMinutes: number, script: (b: TimelineBuilder) => void, patch: Partial<Thread> = {}) => {
    const b = new TimelineBuilder(id, t - (ageMinutes + 5) * MINUTE);
    b.begin();
    b.user(task);
    script(b);
    const model = SEED_TEAM.find((h) => h.name === name)?.model ?? null;
    put(thread(id, `${name}: ${task}`, status, ageMinutes, { model, helper: { of: TEAM_MAIN_THREAD_ID, name, task, review: "none", in_review: false }, ...patch }), b);
  };
  const versions: [string, string, ThreadStatus, string][] = [
    ["writer", "Review page as cards, one per topic", "idle", "The card layout is done, with pictures at desktop and phone size."],
    ["researcher", "Review page as a side column and a plain list", "idle", "The list layout is done, with pictures at desktop and phone size."],
    ["writer", "Review page as a timeline of the week", "running", "The days are laid out. Working on the phone layout."],
  ];
  versions.forEach(([name, task, status, said], i) =>
    helper(TEAM_VARIANT_THREAD_IDS[i]!, name, task, status, 12 + i, (b) => {
      b.say(said);
      if (status !== "running") b.end("completed", usage(8_000, 0.03));
    }),
  );
  helper(TEAM_HELPER_THREAD_IDS.working, "researcher", "Collect last week's meeting notes", "running", 1, (b) => {
    b.add({ type: "file_read", paths: ["weekly/2024-w22.md", "weekly/2024-w23.md"] });
    b.say("Two of the three meetings have notes. Looking for the third.");
    b.end("completed", usage(6_000, 0.01));
  });
  helper(TEAM_HELPER_THREAD_IDS.waiting, "writer", "Draft the weekly summary", "needs_you", 3, (b) => {
    b.say("I have an outline. I'd like to write it to a new file.");
    b.add({ type: "approval", request_id: "req-notes-draft", request: { type: "command", command: "mkdir -p drafts", cwd: null, reason: "Make a folder for the draft" }, decision: null }, { status: "in_progress" });
  });
  helper(
    TEAM_HELPER_THREAD_IDS.finished,
    "researcher",
    "List the action items still open",
    "idle",
    9,
    (b) => {
      b.say("Five action items are still open. The oldest is three weeks old: **renew the domain**.");
      b.end("completed", usage(7_500, 0.02));
    },
    { unread: true, preview: "Five action items are still open." },
  );
}
