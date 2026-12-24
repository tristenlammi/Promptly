import type { ConversationUsage, Project, Thread, Usage, WorktreeLeft } from "@/protocol";
import { newId, now } from "../ids";
import { defaultIssuesSetup, defaultProjectSetup } from "../projectSetup";
import { Workspace } from "../workspace";
import { fail, type HandlerContext, type HandlerGroup } from "./common";
import { threadHandlers } from "./threads";

type ProjectMethods = "projects.list" | "projects.add" | "projects.update" | "projects.remove" | "projects.main" | "projects.plans" | "projects.usage" | "projects.icon";

export function projectHandlers(ctx: HandlerContext): HandlerGroup<ProjectMethods> {
  const list = () => ({ projects: [...ctx.state.projects].sort((a, b) => b.last_opened_at - a.last_opened_at) });
  const changed = () => ctx.emit("projects.changed", list());
  const find = (id: string): Project => ctx.state.projects.find((p) => p.id === id) ?? fail("not_found", "That project no longer exists.");

  // Two askers at the same moment get the same Main thread, not one each.
  const opening = new Map<string, Promise<Thread>>();

  return {
    "projects.list": list,
    "projects.add": (p) => {
      const path = p.path.trim().replace(/[\\/]+$/, "");
      if (!(path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path))) fail("invalid", "Choose a folder by its full path, for example /home/sam/code/my-app.");
      const existing = ctx.state.projects.find((x) => x.path === path);
      if (existing) return existing;
      const name = p.name?.trim() || path.split(/[\\/]/).pop() || "Project";
      const t = now();
      const project: Project = {
        id: newId("p"),
        name,
        path,
        exists: true,
        is_git: false,
        created_at: t,
        last_opened_at: t,
        default_provider: null,
        default_model: null,
        scripts: [],
        setup_command: null,
        permission_rules: { allow: [], ask: [], deny: [] }, team: [], hooks: [],
        setup: defaultProjectSetup(false),
      };
      ctx.state.projects.push(project);
      ctx.state.projectWorkspaces.set(
        project.id,
        new Workspace({ root: path, isRepo: false, files: { "README.md": { kind: "text", text: `# ${name}\n` } } }),
      );
      changed();
      return project;
    },
    "projects.update": (p) => {
      const project = find(p.project_id);
      if (p.name != null) {
        if (!p.name.trim()) fail("invalid", "A project needs a name.");
        project.name = p.name.trim();
      }
      if (p.permission_rules) {
        const bad = [...p.permission_rules.allow, ...p.permission_rules.ask, ...p.permission_rules.deny].find((r) => !/^[A-Za-z_][\w:.*-]*(\(.+\))?$/.test(r));
        if (bad !== undefined) fail("invalid", `"${bad}" can't be a rule.`);
        project.permission_rules = p.permission_rules;
      }
      if (p.team) project.team = p.team;
      if (p.hooks) project.hooks = p.hooks;
      if (p.setup) {
        const u = p.setup.usage;
        if (!Number.isInteger(u.helpers_at_once) || u.helpers_at_once < 1 || u.helpers_at_once > 50) fail("invalid", "Helpers at once must be between 1 and 50.");
        if (!Number.isInteger(u.slow_at_percent) || u.slow_at_percent < 1 || u.slow_at_percent > 100) fail("invalid", "The percentage to hold work back at must be between 1 and 100.");
        if (u.plan_limit_percent != null && (u.plan_limit_percent < 1 || u.plan_limit_percent > 100)) fail("invalid", "The limit for one plan must be between 1 and 100 percent.");
        if (p.setup.memory && !ctx.state.providers.some((x) => x.id === p.setup?.memory?.provider_id)) fail("invalid", `There is no agent called "${p.setup.memory.provider_id}".`);
        const was = project.setup.issues ?? defaultIssuesSetup();
        const i = p.setup.issues ?? was;
        if (!Number.isInteger(i.daily_cap) || i.daily_cap < 1 || i.daily_cap > 50) fail("invalid", "Fixes a day must be between 1 and 50.");
        if (!Number.isInteger(i.digest_hours) || i.digest_hours < 1 || i.digest_hours > 168) fail("invalid", "The hours between words about ready fixes must be between 1 and 168.");
        // The Main thread, and when the person was last told of ready fixes, are the engine's to keep.
        project.setup = {
          ...p.setup,
          check_command: p.setup.check_command?.trim() || null,
          run_command: p.setup.run_command?.trim() || null,
          main_thread: project.setup.main_thread ?? null,
          issues: { ...i, label: i.label.trim() || "app-report", logs: i.logs.map((l) => l.trim()).filter(Boolean), last_digest_at: was.last_digest_at ?? null },
        };
        if (i.enabled !== was.enabled || i.mode !== was.mode) ctx.emit("issues.changed", { project_id: project.id });
      }
      if (p.default_provider !== undefined) project.default_provider = p.default_provider;
      if (p.default_model !== undefined) project.default_model = p.default_model;
      if (p.setup_command !== undefined) project.setup_command = p.setup_command;
      if (p.scripts != null) project.scripts = p.scripts;
      changed();
      return project;
    },
    // The mock's projects have no files a picture could be in.
    "projects.icon": () => ({ version: null, data: null }),
    "projects.plans": (p) => {
      const project = find(p.project_id);
      project.setup = { ...project.setup, plans: p.plans };
      changed();
      return project;
    },
    // What each conversation used, added up from its turns' own figures.
    "projects.usage": (p) => {
      find(p.project_id);
      const conversations: ConversationUsage[] = [];
      for (const { thread: t, turns } of ctx.state.threads.values()) {
        const mine = turns.filter((x) => x.started_at >= (p.since ?? 0));
        if (t.project_id !== p.project_id || mine.length === 0) continue;
        const sum = (pick: (u: Usage) => number | null | undefined) => mine.reduce((n, x) => n + ((x.usage && pick(x.usage)) ?? 0), 0);
        conversations.push({
          thread_id: t.id,
          title: t.title,
          used_for: !t.helper ? "chat" : t.helper.name === "reviewer" ? "review" : "helper",
          reviews: t.helper?.reviews ?? null,
          provider_id: t.provider_id,
          model: t.model ?? null,
          turns: mine.length,
          told: mine.filter((x) => x.usage).length,
          input_tokens: sum((u) => u.input_tokens),
          cached_input_tokens: sum((u) => u.cached_input_tokens),
          output_tokens: sum((u) => u.output_tokens),
          cost_usd: sum((u) => u.cost_usd),
        });
      }
      return { conversations: conversations.sort((a, b) => b.cost_usd - a.cost_usd) };
    },
    "projects.main": (p) => {
      const project = find(p.project_id);
      const known = project.setup.main_thread ? ctx.state.threads.get(project.setup.main_thread) : undefined;
      if (known) return known.thread;
      const waiting = opening.get(project.id);
      if (waiting) return waiting;
      // Made on first asking, in the project's own folder, with the orchestrator's agent and model.
      const made = (async () => {
        const thread = await threadHandlers(ctx)["threads.create"]({
          project_id: project.id,
          title: "Main",
          workspace: { kind: "local" },
          effort: project.setup.orchestrator_effort ?? null,
        });
        project.setup.main_thread = thread.id;
        changed();
        return thread;
      })();
      opening.set(project.id, made);
      void made.finally(() => opening.delete(project.id));
      return made;
    },
    "projects.remove": (p) => {
      find(p.project_id);
      const left: WorktreeLeft[] = [];
      for (const [id, rec] of ctx.state.threads) {
        if (rec.thread.project_id !== p.project_id) continue;
        const w = rec.thread.workspace;
        if (w.kind === "worktree") {
          // Like the engine: the folder goes only when asked, and only with nothing uncommitted.
          const dirty = rec.workspace.status({ kind: "thread", thread_id: id }).files.length;
          const asked = p.remove_worktrees === true;
          if (!asked || dirty > 0) {
            left.push({
              thread_id: id,
              title: rec.thread.title,
              path: w.path,
              branch: w.branch,
              reason: asked ? `It has ${dirty} file${dirty === 1 ? "" : "s"} with changes that aren't committed. Removing it would lose them.` : null,
            });
          }
        }
        rec.running?.abort(new DOMException("Removed", "AbortError"));
        ctx.state.threads.delete(id);
        ctx.emit("thread.deleted", { thread_id: id });
      }
      ctx.state.projects = ctx.state.projects.filter((x) => x.id !== p.project_id);
      ctx.state.projectWorkspaces.delete(p.project_id);
      changed();
      return left.length > 0 ? { worktrees_left: left } : {};
    },
  };
}
