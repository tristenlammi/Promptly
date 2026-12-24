import type { AgentEntry, AgentScope, MemoryFile, McpServer, TeamGrant, VariantPicture } from "@/protocol";
import { now } from "../ids";
import { fail, threadRecord, type HandlerContext, type HandlerGroup } from "./common";

/** The mock's MCP servers, per agent: one that is there from the start, and what is added. */
const mcp = new WeakMap<object, Map<string, McpServer[]>>();

function serversOf(ctx: HandlerContext, providerId: string): McpServer[] {
  let all = mcp.get(ctx.state);
  if (!all) mcp.set(ctx.state, (all = new Map()));
  let mine = all.get(providerId);
  if (!mine) {
    mine = [
      { name: "filesystem", target: "npx -y @modelcontextprotocol/server-filesystem .", transport: "stdio", status: "connected", status_text: "Connected", origin: "own" },
      { name: "plugin:tracker:issues", target: "https://mcp.example.test/issues", transport: "http", status: "needs_sign_in", status_text: "Needs authentication", origin: "plugin" },
    ];
    all.set(providerId, mine);
  }
  return mine;
}

/** The mock's helper agents, per agent: two from the start, and what is made. */
const helpers = new WeakMap<object, Map<string, AgentEntry[]>>();

function helpersOf(ctx: HandlerContext, providerId: string): AgentEntry[] {
  let all = helpers.get(ctx.state);
  if (!all) helpers.set(ctx.state, (all = new Map()));
  let mine = all.get(providerId);
  if (!mine) {
    mine = [
      {
        scope: "user",
        path: "~/.claude/agents/test-runner.md",
        hidden_by_project: false,
        agent: { name: "test-runner", description: "Runs the tests and reports what failed.", model: "haiku", tools: ["Bash", "Read"], prompt: "Run the tests. Reply with what failed." },
      },
      {
        scope: "user",
        path: "~/.claude/agents/reviewer.md",
        hidden_by_project: false,
        agent: { name: "reviewer", description: "Reviews a change for faults.", model: null, tools: [], prompt: "Review the change you are given." },
      },
    ];
    all.set(providerId, mine);
  }
  return mine;
}

/** The mock's instruction files: one written, two not. */
const memory = new WeakMap<object, { file: MemoryFile; text: string }[]>();

function memoryOf(ctx: HandlerContext) {
  let all = memory.get(ctx.state);
  if (!all) {
    const text = "# Notes\n\nRun the tests before you finish.\n";
    all = [
      { file: { path: "/home/sam/code/acme-web/CLAUDE.md", scope: "project", readers: ["Claude Code"], exists: true, bytes: text.length }, text },
      { file: { path: "/home/sam/code/acme-web/AGENTS.md", scope: "project", readers: ["Codex", "Antigravity CLI"], exists: false, bytes: 0 }, text: "" },
      { file: { path: "/home/sam/.claude/CLAUDE.md", scope: "user", readers: ["Claude Code"], exists: false, bytes: 0 }, text: "" },
    ];
    memory.set(ctx.state, all);
  }
  return all;
}

/** What each thread's team may do without asking (the mock keeps what a test puts there). */
const teamGrants = new WeakMap<object, Map<string, TeamGrant[]>>();
export function grantsOf(ctx: { state: object }, threadId: string): TeamGrant[] {
  let all = teamGrants.get(ctx.state);
  if (!all) teamGrants.set(ctx.state, (all = new Map()));
  let mine = all.get(threadId);
  if (!mine) all.set(threadId, (mine = []));
  return mine;
}

/** A page drawn as blocks: a header, and under it a layout that differs by version, in light or dark. */
function variantSvg(picture: VariantPicture, version: number): string {
  const { width: w, height: h } = picture;
  const dark = picture.theme === "dark";
  const hue = [18, 205, 140, 280][version % 4]!;
  const page = dark ? "hsl(30 6% 12%)" : "hsl(40 30% 97%)";
  const block = dark ? "hsl(30 5% 22%)" : "hsl(35 14% 88%)";
  const accent = `hsl(${hue} 55% ${dark ? 60 : 46}%)`;
  const pad = Math.round(w * 0.05);
  const head = Math.round(h * 0.1);
  const top = head + pad;
  const inner = w - pad * 2;
  const rect = (x: number, y: number, rw: number, rh: number, fill: string) => `<rect x="${Math.round(x)}" y="${Math.round(y)}" width="${Math.round(rw)}" height="${Math.round(rh)}" rx="${Math.round(w * 0.012)}" fill="${fill}"/>`;
  const body: string[] = [];
  if (version % 3 === 0) {
    // A wide lead block, then a row of three.
    body.push(rect(pad, top, inner, h * 0.3, accent));
    for (let i = 0; i < 3; i++) body.push(rect(pad + (i * (inner + pad / 2)) / 3, top + h * 0.3 + pad / 2, inner / 3 - pad / 2, h * 0.34, block));
  } else if (version % 3 === 1) {
    // A side column and a list.
    body.push(rect(pad, top, inner * 0.28, h - top - pad, accent));
    for (let i = 0; i < 4; i++) body.push(rect(pad + inner * 0.32, top + i * ((h - top - pad) / 4), inner * 0.68, (h - top - pad) / 4 - pad / 3, block));
  } else {
    // A grid of four with one picked out.
    for (let i = 0; i < 4; i++) body.push(rect(pad + (i % 2) * (inner / 2 + pad / 4), top + Math.floor(i / 2) * ((h - top - pad) / 2), inner / 2 - pad / 4, (h - top - pad) / 2 - pad / 3, i === 1 ? accent : block));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${page}"/><rect width="${w}" height="${head}" fill="${block}"/>${rect(pad, head * 0.3, w * 0.18, head * 0.4, accent)}${body.join("")}</svg>`;
}

const helperPath = (scope: AgentScope, name: string) => `${scope === "project" ? "." : "~"}/.claude/agents/${name}.md`;

export function providerHandlers(
  ctx: HandlerContext,
): HandlerGroup<"providers.list" | "providers.refresh" | "providers.update" | "mcp.list" | "mcp.add" | "mcp.remove" | "agents.list" | "agents.save" | "agents.remove" | "team.hand" | "team.plan_answer" | "team.variant_answer" | "team.variant_picture" | "team.grants" | "team.revoke" | "memory.list" | "memory.read" | "memory.write"> {
  return {
    "providers.list": () => ({ providers: ctx.state.providers }),
    "providers.refresh": async () => {
      await ctx.sleep(600);
      const result = { providers: ctx.state.providers };
      ctx.emit("providers.changed", result);
      return result;
    },
    "providers.update": async (p) => {
      await ctx.sleep(1500);
      const old = ctx.state.providers.find((x) => x.id === p.provider_id && x.installed) ?? fail("conflict", "That agent is not installed on this computer.");
      ctx.state.providers = ctx.state.providers.map((x) => (x === old ? { ...x, version: old.update?.version ?? x.version, update: null } : x));
      const result = { providers: ctx.state.providers };
      ctx.emit("providers.changed", result);
      return result;
    },
    "mcp.list": async (p) => {
      await ctx.sleep(300);
      return { servers: [...serversOf(ctx, p.provider_id)] };
    },
    "mcp.add": (p) => {
      const all = serversOf(ctx, p.provider_id);
      if (all.some((s) => s.name === p.name)) fail("invalid", `A server named ${p.name} is already there.`);
      const s = p.server;
      all.push({
        name: p.name,
        target: s.type === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : s.url,
        transport: s.type,
        status: "connected",
        status_text: "Connected",
        origin: "own",
      });
      return {};
    },
    "mcp.remove": (p) => {
      const all = serversOf(ctx, p.provider_id);
      const at = all.findIndex((s) => s.name === p.name);
      if (at < 0) fail("not_found", `No server is named ${p.name}.`);
      all.splice(at, 1);
      return {};
    },
    "agents.list": async (p) => {
      await ctx.sleep(100);
      return { agents: helpersOf(ctx, p.provider_id).filter((e) => e.scope === "user" || !!p.project_id), unreadable: [] };
    },
    "agents.save": (p) => {
      const all = helpersOf(ctx, p.provider_id);
      if (p.scope === "project" && !p.project_id) fail("invalid", "A project's helper needs the project it is for.");
      const at = p.replaces ? all.findIndex((e) => e.scope === p.scope && e.agent.name === p.replaces) : -1;
      if (p.replaces && at < 0) fail("invalid", `The helper "${p.replaces}" is not there any more.`);
      if (all.some((e, i) => i !== at && e.scope === p.scope && e.agent.name === p.agent.name)) fail("invalid", `There is already a helper called "${p.agent.name}" here.`);
      const entry: AgentEntry = { scope: p.scope, path: helperPath(p.scope, p.agent.name), hidden_by_project: false, agent: { ...p.agent, tools: p.agent.tools ?? [] } };
      if (at >= 0) all[at] = entry;
      else all.push(entry);
      return entry;
    },
    "memory.list": (p) => ({ files: memoryOf(ctx).filter((f) => f.file.scope === "user" || !!p.project_id).map((f) => f.file) }),
    "memory.read": (p) => {
      const f = memoryOf(ctx).find((x) => x.file.path === p.path) ?? fail("invalid", "That is not one of the agents' instruction files.");
      return { text: f.text };
    },
    "memory.write": (p) => {
      const f = memoryOf(ctx).find((x) => x.file.path === p.path) ?? fail("invalid", "That is not one of the agents' instruction files.");
      f.text = p.text.trim() ? p.text : "";
      f.file = { ...f.file, exists: !!f.text, bytes: f.text.length };
      return f.file;
    },
    "team.grants": (p) => ({ grants: grantsOf(ctx, p.thread_id) }),
    "team.revoke": (p) => {
      const left = p.key == null ? [] : grantsOf(ctx, p.thread_id).filter((g) => g.key !== p.key);
      teamGrants.get(ctx.state)!.set(p.thread_id, left);
      return { grants: left };
    },
    // The person's answer to a plan: the item says how it was answered from then on. The
    // mock has no helpers to run, so a started plan starts nothing.
    "team.plan_answer": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      const item = rec.items.find((i) => i.id === p.item_id);
      if (!item || item.kind.type !== "team_plan") fail("not_found", "That plan is no longer there.");
      const a = p.answer;
      if (a.kind === "go_on") {
        const limit = item.kind.limit;
        if (!limit?.paused) fail("conflict", "That plan isn't waiting any more.");
        item.kind.limit = { ...limit, percent: Math.ceil(limit.used) + limit.each, paused: false };
        ctx.emit("thread.item", { thread_id: rec.thread.id, item });
        return {};
      }
      if (item.kind.state.state !== "proposed") fail("invalid", "That plan has already been answered.");
      if (a.kind === "start") {
        if (a.steps.length === 0) fail("invalid", "A plan needs at least one step.");
        const bad = a.steps.findIndex((s, i) => s.after.some((n) => n < 1 || n > i));
        if (bad >= 0) fail("invalid", `Step ${bad + 1} can only wait for steps before it.`);
        item.kind.steps = a.steps;
        item.kind.state = { state: "started" };
      } else if (a.kind === "changes") {
        if (!a.text.trim()) fail("invalid", "Say what should change.");
        item.kind.state = { state: "changes_asked", text: a.text };
      } else item.kind.state = { state: "dropped" };
      item.status = a.kind === "start" ? "completed" : "cancelled";
      item.completed_at = now();
      ctx.emit("thread.item", { thread_id: rec.thread.id, item });
      if (rec.thread.status === "needs_you" && !rec.running) {
        rec.thread.status = "idle";
        rec.thread.updated_at = now();
        ctx.emit("thread.updated", rec.thread);
      }
      return {};
    },
    // The person's answer to a set of versions: the item says how it was answered from then
    // on. The mock has no copies to merge or put away, so nothing else changes.
    "team.variant_answer": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      const item = rec.items.find((i) => i.id === p.item_id);
      if (!item || item.kind.type !== "variants") fail("not_found", "Those versions are no longer there.");
      if (item.kind.state.state !== "open") fail("invalid", "Those versions have already been answered.");
      const a = p.answer;
      if (a.kind === "pick") {
        const option = item.kind.options.find((o) => o.run === a.run);
        if (!option) fail("invalid", "That version is not one of these.");
        if (option.state !== "ready") fail("invalid", "That version is not ready to be chosen.");
        item.kind.state = { state: "picked", run: a.run };
      } else if (a.kind === "mix") {
        if (!a.text.trim()) fail("invalid", "Say what to take from each version.");
        item.kind.state = { state: "mix_asked", text: a.text };
      } else item.kind.state = { state: "dropped" };
      item.status = a.kind === "drop" ? "cancelled" : "completed";
      item.completed_at = now();
      ctx.emit("thread.item", { thread_id: rec.thread.id, item });
      return {};
    },
    // A drawn stand-in for a helper's screenshot: blocks laid out differently for each version, in the picture's theme.
    "team.variant_picture": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      for (const item of rec.items) {
        if (item.kind.type !== "variants") continue;
        for (const [version, option] of item.kind.options.entries()) {
          const picture = option.pictures.find((x) => x.id === p.picture_id);
          if (picture) return { mime: "image/svg+xml", data: btoa(variantSvg(picture, version)) };
        }
      }
      return fail("not_found", "That picture is no longer there.");
    },
    // The mock has no helpers to run: the handover is taken and nothing comes of it.
    "team.hand": (p) => {
      if (!p.task.trim()) fail("invalid", "Say what the helper should do.");
      return { turn_id: `handed-${p.helper}`, queued: false, steered: false };
    },
    "agents.remove": (p) => {
      const all = helpersOf(ctx, p.provider_id);
      const at = all.findIndex((e) => e.scope === p.scope && e.agent.name === p.name);
      if (at < 0) fail("invalid", `The helper "${p.name}" is not there any more.`);
      all.splice(at, 1);
      return {};
    },
  };
}
