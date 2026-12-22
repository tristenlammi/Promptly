import type { Access, Mode, ThreadStatus, Usage } from "@/protocol";
import { TimelineBuilder, usage } from "./builder";
import type { SeededTimeline } from "./showcase";

/** What a seeded thread is, before its timeline. */
export interface ThreadSeed {
  id: string;
  projectId: string;
  title: string;
  status: ThreadStatus;
  provider: string;
  model: string | null;
  mode: Mode;
  access: Access;
  worktree?: { branch: string; base: string };
  ageMinutes: number;
  archived?: boolean;
  unread?: boolean;
  usage?: Usage;
  /** Messages that were waiting when the app last stopped: held until sent again. */
  held?: string[];
  /** Builds the timeline into the builder. */
  script(b: TimelineBuilder): void;
}

export const SHOWCASE_THREAD_ID = "t-showcase";
export const RUNNING_THREAD_ID = "t-pagination";
/** A thread of the scripted demo agent (provider `fake`). */
export const DEMO_THREAD_ID = "t-demo";
/** An idle thread with a held message (`QueuedMessage::held`). */
export const HELD_THREAD_ID = "t-readme";

const simple =
  (ask: string, answer: string, extra?: (b: TimelineBuilder) => void) =>
  (b: TimelineBuilder): void => {
    b.begin();
    b.user(ask);
    b.think("Let me look at the relevant files first.");
    extra?.(b);
    b.say(answer);
    b.end("completed", usage(12_000 + ask.length * 40, 0.08));
  };

export const THREAD_SEEDS: ThreadSeed[] = [
  {
    id: RUNNING_THREAD_ID,
    projectId: "p-acme-web",
    title: "Add pagination to the invoices table",
    status: "running",
    provider: "claude",
    model: "claude-opus-4-5",
    mode: "build",
    access: "full_access",
    worktree: { branch: "pp/invoice-pagination", base: "main" },
    ageMinutes: 1,
    usage: usage(24_000, 0.18),
    script: simple("Sketch how pagination would fit into the invoices table.", "The hook is the right place: `useInvoices(page, size)`. I'll build it next.", (b) =>
      b.add({ type: "file_read", paths: ["src/components/InvoiceTable.tsx", "src/lib/api.ts"] }),
    ),
  },
  {
    id: "t-dark-mode",
    projectId: "p-acme-web",
    title: "Fix dark mode contrast in settings",
    status: "needs_you",
    provider: "claude",
    model: "claude-sonnet-4-5",
    mode: "build",
    access: "supervised",
    worktree: { branch: "pp/dark-contrast", base: "main" },
    ageMinutes: 14,
    unread: true,
    usage: usage(31_000, 0.12),
    script: (b) => {
      b.begin();
      b.user("The settings page is hard to read in dark mode. Fix the contrast.");
      b.think("The settings page uses hard-coded greys. I should check the CSS first and run the contrast checker.");
      b.add({ type: "search", query: "#999", path: "src", summary: "7 matches in src/styles.css" });
      b.say("The muted text uses `#999` on `#222`, which is 3.9:1. I'd like to run the contrast checker to confirm before changing it.");
      b.add({ type: "approval", request_id: "req-dark-cmd", request: { type: "command", command: "npx wcag-contrast '#999' '#222'", cwd: null, reason: "Measure the current contrast" }, decision: null }, { status: "in_progress" });
    },
  },
  {
    id: "t-flaky",
    projectId: "p-acme-web",
    title: "Investigate flaky date test",
    status: "failed",
    provider: "claude",
    model: "claude-opus-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 95,
    usage: usage(18_000, 0.09),
    script: (b) => {
      b.begin();
      b.user("tests/format.test.ts fails on CI sometimes. Why?");
      b.add({ type: "command", command: "npx vitest run tests/format.test.ts", cwd: null, output: " FAIL  tests/format.test.ts > date\nAssertionError: expected '1969-12-31' to be '1970-01-01'\n", exit_code: 1, duration_ms: 1_800 }, { status: "failed" });
      b.add({ type: "error", message: "Claude Code stopped unexpectedly (exit code 137). The machine may have run out of memory." });
      b.end("failed", usage(18_000, 0.09), "Claude Code stopped unexpectedly (exit code 137).");
    },
  },
  {
    id: HELD_THREAD_ID,
    projectId: "p-acme-web",
    title: "Tidy up the README",
    status: "idle",
    provider: "claude",
    model: "claude-haiku-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 5,
    unread: true,
    held: ["Also add a short section on running the tests."],
    script: simple("Tidy up the README and add a deploy section.", "Added a **Deploying** section and fixed the script list. The change is staged for you to review."),
  },
  {
    id: "t-react19",
    projectId: "p-acme-web",
    title: "Upgrade to React 19",
    status: "idle",
    provider: "claude",
    model: "claude-opus-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 24 * 6,
    archived: true,
    script: simple("Upgrade the app to React 19.", "Upgraded. `forwardRef` is no longer needed in `Button`, so I removed it."),
  },
  {
    id: "t-codex-login",
    projectId: "p-acme-web",
    title: "Try Codex on the login form",
    status: "idle",
    provider: "codex",
    model: "gpt-5-codex",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 26,
    script: simple("Add client-side validation to the login form.", "Added validation for the email and password fields with inline messages."),
  },
  {
    id: DEMO_THREAD_ID,
    projectId: "p-acme-web",
    title: "Try the demo agent",
    status: "idle",
    provider: "fake",
    model: "fake-smart",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 24 * 3,
    script: simple("Show me what you can do.", "I'm the demo agent: I follow words in your message. Try **write**, **edit**, **run**, **ask**, **plan**, **slow** or **error**."),
  },
  {
    id: "t-webhooks",
    projectId: "p-billing",
    title: "Retry failed webhooks with backoff",
    status: "idle",
    provider: "claude",
    model: "claude-opus-4-5",
    mode: "build",
    access: "auto_edit",
    worktree: { branch: "pp/webhook-retry", base: "main" },
    ageMinutes: 40,
    unread: true,
    usage: usage(88_000, 1.32),
    script: simple(
      "Payment webhooks that fail are lost. Retry them with exponential backoff.",
      "Webhooks now go into a `webhook_attempts` table and a worker retries them at 1, 4, 16 and 64 minutes before giving up.",
      (b) => b.add({ type: "command", command: "cargo test webhooks", cwd: null, output: "running 6 tests\n......\ntest result: ok. 6 passed; 0 failed\n", exit_code: 0, duration_ms: 9_400 }),
    ),
  },
  {
    id: "t-schema",
    projectId: "p-billing",
    title: "Explain the invoice SQL schema",
    status: "idle",
    provider: "claude",
    model: "claude-sonnet-4-5",
    mode: "plan",
    access: "supervised",
    ageMinutes: 60 * 3,
    script: simple("Explain the invoices table and what indexes it needs.", "There is one table, `invoices`, keyed by `id`. Listing by date needs an index on `issued_at desc`."),
  },
  {
    id: "t-report",
    projectId: "p-billing",
    title: "Speed up the monthly report query",
    status: "idle",
    provider: "claude",
    model: "claude-opus-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 30,
    script: simple("The monthly report takes 40 seconds. Make it faster.", "The report scanned every invoice. With a partial index and a `date_trunc` group it now takes 0.8 s."),
  },
  {
    id: "t-errors",
    projectId: "p-billing",
    title: "Make API errors readable",
    status: "idle",
    provider: "claude",
    model: "claude-sonnet-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 24 * 2,
    script: simple("Our API errors are just status codes. Return a sentence with each.", "Every error now has `{ code, message }` with a sentence a customer can act on."),
  },
  {
    id: "t-weekly",
    projectId: "p-notes",
    title: "Summarise this week's notes",
    status: "idle",
    provider: "claude",
    model: "claude-haiku-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 8,
    script: simple("Summarise this week's journal.", "This week: invoice filters shipped, customers want pagination, and the date test is still flaky.", (b) =>
      b.add({ type: "file_read", paths: ["journal/2026-12-01.md", "journal/2026-12-08.md"] }),
    ),
  },
  {
    id: "t-names",
    projectId: "p-notes",
    title: "Brainstorm names for the digest",
    status: "idle",
    provider: "claude",
    model: "claude-opus-4-5",
    mode: "build",
    access: "auto_edit",
    ageMinutes: 60 * 24 * 4,
    script: simple("Brainstorm names for the weekly invoice digest.", "A few: **Ledger Lines**, **The Weekly Tally**, **Paid & Pending**, **Dues Digest**."),
  },
];

export function buildTimeline(seed: ThreadSeed, startAt: number): SeededTimeline {
  const b = new TimelineBuilder(seed.id, startAt);
  seed.script(b);
  return { turns: b.turns, items: b.items, nextSeq: b.nextSeq, checkpoints: [], lastTime: b.lastTime };
}
