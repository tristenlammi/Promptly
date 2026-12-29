import type { Project, Thread } from "@/protocol";
import { DAY, MINUTE, now } from "../ids";
import { defaultProjectSetup } from "../projectSetup";
import { defaultSettings } from "../settings";
import type { MockState, ThreadRecord } from "../state";
import { Workspace } from "../workspace";
import { BROWSER_CHAT_ID, seedBrowserChat, shelled } from "./browserChat";
import { acmeFiles, billingFiles, notesFiles } from "./files";
import { seedIssues } from "./issues";
import { buildLongTimeline, LONG_THREAD_ID } from "./long";
import { seedProviders } from "./providers";
import { buildShowcase, seedTeam, type SeededTimeline } from "./showcase";
import { buildTimeline, SHOWCASE_THREAD_ID, THREAD_SEEDS } from "./threads";

export { DEMO_THREAD_ID, HELD_THREAD_ID, RUNNING_THREAD_ID, SHOWCASE_THREAD_ID } from "./threads";
export { LONG_THREAD_ID, LONG_THREAD_TURNS } from "./long";
export const PROJECT_IDS = { acme: "p-acme-web", billing: "p-billing", notes: "p-notes" } as const;

const HOME = "/home/sam";

function projects(t: number): Project[] {
  return [
    {
      id: PROJECT_IDS.acme,
      name: "acme-web",
      path: `${HOME}/code/acme-web`,
      exists: true,
      is_git: true,
      created_at: t - 40 * DAY,
      last_opened_at: t - 2 * MINUTE,
      default_provider: "claude",
      default_model: null,
      scripts: [
        { name: "dev", command: "npm run dev" },
        { name: "test", command: "npm test" },
        { name: "lint", command: "npm run lint" },
      ],
      setup_command: "npm install",
      permission_rules: { allow: [], ask: [], deny: [] }, team: [], hooks: [],
      setup: defaultProjectSetup(true),
    },
    {
      id: PROJECT_IDS.billing,
      name: "billing-service",
      path: `${HOME}/code/billing-service`,
      exists: true,
      is_git: true,
      created_at: t - 90 * DAY,
      last_opened_at: t - 40 * MINUTE,
      default_provider: null,
      default_model: null,
      scripts: [
        { name: "run", command: "cargo run" },
        { name: "test", command: "cargo test" },
      ],
      setup_command: null,
      permission_rules: { allow: [], ask: [], deny: [] }, team: [], hooks: [],
      setup: defaultProjectSetup(true),
    },
    {
      id: PROJECT_IDS.notes,
      name: "notes",
      path: `${HOME}/notes`,
      exists: true,
      is_git: false,
      created_at: t - 10 * DAY,
      last_opened_at: t - 8 * 60 * MINUTE,
      default_provider: null,
      default_model: null,
      scripts: [],
      setup_command: null,
      permission_rules: { allow: [], ask: [], deny: [] }, team: [], hooks: [],
      setup: defaultProjectSetup(true),
    },
  ];
}

function workspaces(): Map<string, Workspace> {
  const acme = acmeFiles();
  const map = new Map<string, Workspace>();
  map.set(
    PROJECT_IDS.acme,
    new Workspace({
      root: `${HOME}/code/acme-web`,
      isRepo: true,
      head: acme.head,
      index: acme.index,
      files: acme.files,
      branch: "main",
      branches: [
        { name: "main", current: true, remote: false, upstream: "origin/main" },
        { name: "feature/filters", current: false, remote: false, upstream: "origin/feature/filters" },
        { name: "fix/date-utc", current: false, remote: false, upstream: null },
        { name: "origin/main", current: false, remote: true },
        { name: "origin/release-1.4", current: false, remote: true },
      ],
      hasRemote: true,
      upstream: "origin/main",
      ahead: 1,
      behind: 2,
    }),
  );
  // billing-service is in the middle of a merge with one conflicted file (GitStatus::busy).
  const billing = new Workspace({
    root: `${HOME}/code/billing-service`,
    isRepo: true,
    files: billingFiles(),
    branch: "main",
    branches: [
      { name: "main", current: true, remote: false, upstream: "origin/main" },
      { name: "origin/main", current: false, remote: true },
    ],
    hasRemote: true,
    upstream: "origin/main",
  });
  billing.busy = "merge";
  billing.conflicted.add("src/webhooks.rs");
  map.set(PROJECT_IDS.billing, billing);
  map.set(PROJECT_IDS.notes, new Workspace({ root: `${HOME}/notes`, isRepo: false, files: notesFiles() }));
  return map;
}

function record(thread: Thread, tl: SeededTimeline, workspace: Workspace, held: string[] = []): ThreadRecord {
  return {
    thread,
    turns: tl.turns,
    items: tl.items,
    nextSeq: tl.nextSeq,
    workspace,
    checkpoints: tl.checkpoints,
    approveAll: false,
    queued: held.map((text, i) => ({
      turn_id: `${thread.id}-held${i + 1}`,
      thread_id: thread.id,
      input: [{ type: "text", text }],
      created_at: thread.updated_at - 60_000 + i,
      held: true,
    })),
    running: null,
    pendingApprovals: new Map(),
    pendingQuestions: new Map(),
  };
}

/** The mock's starting state: three projects and a dozen threads, or nothing at all. */
export function createState(seed: boolean): MockState {
  const t = now();
  const state: MockState = {
    settings: { ...defaultSettings(), default_provider: "claude" },
    // With the browser beside it, an agent that can use its tabs.
    providers: seedProviders().map((p) => (shelled() ? { ...p, capabilities: { ...p.capabilities, agent_preview: p.id === "claude" || p.id === "fake" } } : p)),
    projects: [],
    projectWorkspaces: new Map(),
    threads: new Map(),
    terminals: new Map(),
    attachments: new Map(),
    issues: [],
    jobs: [],
    jobRuns: [],
    issuesChecked: new Map(),
    dataDir: `${HOME}/.local/share/promptly`,
    homeDir: HOME,
  };
  if (!seed) return state;
  state.projects = projects(t);
  state.projectWorkspaces = workspaces();

  // The showcase thread.
  const acmeWs = state.projectWorkspaces.get(PROJECT_IDS.acme);
  if (acmeWs) {
    const tl = buildShowcase(SHOWCASE_THREAD_ID, t - 3 * 60 * MINUTE, new Map(acmeWs.head), acmeWs.snapshot());
    // Saved points that could not hold everything: rewind leaves these as they are.
    for (const cp of tl.checkpoints) {
      cp.checkpoint.too_large = ["assets/demo-recording.mp4"];
      cp.checkpoint.unreadable = ["private/", "data/locked.db"];
    }
    const thread: Thread = {
      id: SHOWCASE_THREAD_ID,
      project_id: PROJECT_IDS.acme,
      title: "Showcase: every kind of item",
      status: "needs_you",
      provider_id: "claude",
      model: "claude-opus-4-5",
      effort: "high",
      mode: "build",
      access: "supervised",
      workspace: { kind: "local", path: acmeWs.root, branch: acmeWs.branch, base_branch: null },
      created_at: t - 3 * 60 * MINUTE,
      updated_at: t - 30_000,
      archived: false,
      unread: true,
      usage: tl.turns.at(-2)?.usage ?? null,
      preview: "I have a few things to check with you before I go on.",
    };
    state.threads.set(thread.id, record(thread, tl, acmeWs));
  }

  for (const s of THREAD_SEEDS) {
    const base = state.projectWorkspaces.get(s.projectId);
    const project = state.projects.find((p) => p.id === s.projectId);
    if (!base || !project) continue;
    const created = t - s.ageMinutes * MINUTE - 10 * MINUTE;
    const tl = buildTimeline(s, created);
    const ws = s.worktree ? base.worktree(`${state.dataDir}/worktrees/${s.id}`, s.worktree.branch) : base;
    const lastText = [...tl.items].reverse().find((i) => i.kind.type === "assistant_message");
    const thread: Thread = {
      id: s.id,
      project_id: s.projectId,
      title: s.title,
      status: s.status,
      provider_id: s.provider,
      model: s.model,
      effort: null,
      mode: s.mode,
      access: s.access,
      workspace: {
        kind: s.worktree ? "worktree" : "local",
        path: ws.root,
        branch: ws.branch,
        base_branch: s.worktree?.base ?? null,
      },
      created_at: created,
      updated_at: t - s.ageMinutes * MINUTE,
      archived: s.archived ?? false,
      unread: s.unread ?? false,
      usage: s.usage ?? tl.turns.at(-1)?.usage ?? null,
      preview: lastText && lastText.kind.type === "assistant_message" ? lastText.kind.text.slice(0, 120) : null,
    };
    state.threads.set(s.id, record(thread, tl, ws, s.held));
  }
  // A project with a team: its Main chat, a plan waiting, helpers at work.
  seedTeam(state, PROJECT_IDS.notes, t);
  // The same project collects its faults: a fix ready, one being made, and reports waiting.
  seedIssues(state, PROJECT_IDS.notes, t);
  if (acmeWs && shelled()) {
    const { thread, timeline } = seedBrowserChat(t, acmeWs.root);
    state.threads.set(BROWSER_CHAT_ID, record(thread, timeline, acmeWs));
  }
  // A very long thread, for performance work.
  if (acmeWs) {
    const tl = buildLongTimeline(t - 4 * DAY);
    const thread: Thread = {
      id: LONG_THREAD_ID,
      project_id: PROJECT_IDS.acme,
      title: "A very long conversation",
      status: "idle",
      provider_id: "claude",
      model: "claude-sonnet-4-5",
      effort: null,
      mode: "build",
      access: "full_access",
      workspace: { kind: "local", path: acmeWs.root, branch: acmeWs.branch, base_branch: null },
      created_at: t - 4 * DAY,
      updated_at: t - 3 * DAY,
      archived: false,
      unread: false,
      usage: tl.turns.at(-1)?.usage ?? null,
      preview: "Step 400 done: the build looked fine.",
    };
    state.threads.set(thread.id, record(thread, tl, acmeWs));
  }
  return state;
}