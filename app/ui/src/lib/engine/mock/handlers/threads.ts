import type { Thread } from "@/protocol";
import { newId, now } from "../ids";
import type { ThreadRecord } from "../state";
import { rewindConversation } from "./checkpoints";
import { fail, threadRecord, type HandlerContext, type HandlerGroup } from "./common";

type ThreadMethods = "threads.list" | "threads.create" | "threads.get" | "threads.update" | "threads.delete" | "threads.commands" | "threads.side" | "threads.fork" | "threads.rewind";

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "thread"
  );
}

export function threadHandlers(ctx: HandlerContext): HandlerGroup<ThreadMethods> {
  return {
    "threads.list": (p) => {
      const threads = [...ctx.state.threads.values()]
        .map((r) => r.thread)
        .filter((t) => (p.project_id == null || t.project_id === p.project_id) && (p.include_archived || !t.archived))
        .sort((a, b) => b.updated_at - a.updated_at);
      return { threads };
    },
    "threads.create": (p) => {
      const project = ctx.state.projects.find((x) => x.id === p.project_id) ?? fail("not_found", "That project no longer exists.");
      const base = ctx.state.projectWorkspaces.get(project.id) ?? fail("not_found", "That project's folder is missing.");
      const s = ctx.state.settings;
      const providerId = p.provider_id ?? project.default_provider ?? s.default_provider ?? "claude";
      const provider = ctx.state.providers.find((x) => x.id === providerId) ?? fail("invalid", `There is no agent called "${providerId}".`);
      const model = p.model ?? project.default_model ?? s.default_model ?? provider.models.find((m) => m.is_default)?.id ?? null;
      const modelInfo = provider.models.find((m) => m.id === model);
      const title = p.title?.trim() || "New thread";
      const id = newId("t");
      const wantWorktree = p.workspace ? p.workspace.kind === "worktree" : s.worktree_by_default && project.is_git;
      let workspace = base;
      let threadWs: Thread["workspace"] = { kind: "local", path: base.root, branch: base.branch, base_branch: null };
      if (wantWorktree) {
        if (!base.isRepo) fail("invalid", "This folder is not a git repository, so a thread cannot have its own worktree. Use the project's folder instead.");
        const opts = p.workspace?.kind === "worktree" ? p.workspace : { base_branch: null, branch: null };
        const branch = opts.branch?.trim() || `pp/${slug(title)}-${id.slice(-4)}`;
        if (base.branches.some((b) => b.name === branch)) fail("conflict", `A branch called ${branch} already exists.`);
        const baseBranch = opts.base_branch ?? base.branch ?? "main";
        workspace = base.worktree(`${ctx.state.dataDir}/worktrees/${id}`, branch);
        threadWs = { kind: "worktree", path: workspace.root, branch, base_branch: baseBranch };
      }
      const t = now();
      const thread: Thread = {
        id,
        project_id: project.id,
        title,
        status: "idle",
        provider_id: providerId,
        model,
        effort: p.effort ?? s.default_effort ?? modelInfo?.default_effort ?? null,
        mode: p.mode ?? s.default_mode,
        access: p.access ?? s.default_access,
        workspace: threadWs,
        created_at: t,
        updated_at: t,
        archived: false,
        unread: false,
        usage: null,
        preview: null,
        side_of: null,
      };
      const rec: ThreadRecord = {
        thread,
        turns: [],
        items: [],
        nextSeq: 1,
        workspace,
        checkpoints: [],
        approveAll: false,
        queued: [],
        running: null,
        pendingApprovals: new Map(),
        pendingQuestions: new Map(),
      };
      ctx.state.threads.set(id, rec);
      project.last_opened_at = t;
      ctx.emit("thread.updated", thread);
      return thread;
    },
    "threads.get": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      return { thread: rec.thread, turns: rec.turns, items: rec.items, queued: rec.queued };
    },
    "threads.update": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      const t = rec.thread;
      if (p.title != null) {
        if (!p.title.trim()) fail("invalid", "A thread needs a title.");
        t.title = p.title.trim();
      }
      if (p.model != null) t.model = p.model;
      if (p.effort != null) t.effort = p.effort;
      if (p.mode != null) t.mode = p.mode;
      if (p.access != null) t.access = p.access;
      if (p.archived != null) t.archived = p.archived;
      if (p.unread != null) t.unread = p.unread;
      // Cleared after the fields above, so model with clear: ["model"] clears it.
      for (const field of p.clear ?? []) {
        if (field === "model") t.model = null;
        else if (field === "effort") t.effort = null;
      }
      // Reading a thread is not a change worth moving it up the list for.
      if (p.title != null || p.model != null || p.effort != null || p.mode != null || p.access != null || p.archived != null || p.clear?.length) t.updated_at = now();
      ctx.emit("thread.updated", t);
      return t;
    },
    "threads.delete": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (p.remove_worktree && rec.thread.workspace.kind === "worktree") {
        const changed = rec.workspace.status({ kind: "thread", thread_id: rec.thread.id }).files.length;
        if (changed > 0 && !p.force) fail("conflict", `That worktree has ${changed} file${changed === 1 ? "" : "s"} with changes that aren't committed. Removing it would lose them.`);
        const project = ctx.state.projectWorkspaces.get(rec.thread.project_id);
        if (project) project.branches = project.branches.filter((b) => b.name !== rec.thread.workspace.branch);
      }
      rec.running?.abort(new DOMException("Deleted", "AbortError"));
      ctx.state.threads.delete(p.thread_id);
      // Its side chat goes with it.
      for (const [id, other] of ctx.state.threads) {
        if (other.thread.side_of !== p.thread_id) continue;
        other.running?.abort(new DOMException("Deleted", "AbortError"));
        ctx.state.threads.delete(id);
        ctx.emit("thread.deleted", { thread_id: id });
      }
      for (const [id, term] of ctx.state.terminals) {
        if (term.terminal.workspace.kind === "thread" && term.terminal.workspace.thread_id === p.thread_id) ctx.state.terminals.delete(id);
      }
      ctx.emit("thread.deleted", { thread_id: p.thread_id });
      return {};
    },
    "threads.commands": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      const provider = ctx.state.providers.find((x) => x.id === rec.thread.provider_id);
      return { commands: provider?.capabilities.slash_commands ?? [] };
    },
    "threads.side": (p) => {
      const parent = threadRecord(ctx, p.thread_id);
      if (parent.thread.side_of) fail("invalid", "This is already a side chat. Start one from the thread it belongs to.");
      const provider = ctx.state.providers.find((x) => x.id === parent.thread.provider_id);
      if (!provider?.capabilities.side_chat) fail("invalid", "This thread's agent can't branch a side chat off a conversation.");
      for (const [id, other] of ctx.state.threads) {
        if (other.thread.side_of !== parent.thread.id) continue;
        other.running?.abort(new DOMException("Deleted", "AbortError"));
        ctx.state.threads.delete(id);
        ctx.emit("thread.deleted", { thread_id: id });
      }
      const t = now();
      const thread: Thread = {
        ...parent.thread,
        id: newId("t"),
        title: "Side chat",
        status: "idle",
        mode: "build",
        access: "supervised",
        created_at: t,
        updated_at: t,
        archived: false,
        unread: false,
        usage: null,
        preview: null,
        side_of: parent.thread.id,
      };
      ctx.state.threads.set(thread.id, {
        thread,
        turns: [],
        items: [],
        nextSeq: 1,
        workspace: parent.workspace,
        checkpoints: [],
        approveAll: false,
        queued: [],
        running: null,
        pendingApprovals: new Map(),
        pendingQuestions: new Map(),
      });
      ctx.emit("thread.updated", thread);
      return thread;
    },
    "threads.fork": (p) => {
      const parent = threadRecord(ctx, p.thread_id);
      if (parent.thread.side_of) fail("invalid", "A side chat can't be forked.");
      const provider = ctx.state.providers.find((x) => x.id === parent.thread.provider_id);
      if (!provider?.capabilities.fork) fail("invalid", "This thread's agent can't pick a conversation up from an earlier point, so the thread can't be forked.");
      const done = parent.turns.filter((t) => t.completed_at != null);
      const upto = p.turn_id ? parent.turns.findIndex((t) => t.id === p.turn_id) : parent.turns.indexOf(done.at(-1)!);
      if (upto < 0) fail("invalid", "There is nothing in this thread to fork from yet.");
      const t = now();
      const id = newId("t");
      const turnIds = new Map(parent.turns.slice(0, upto + 1).map((x) => [x.id, newId("turn")]));
      const itemIds = new Map<string, string>();
      const items = parent.items
        .filter((i) => turnIds.has(i.turn_id))
        .map((i, n) => {
          const fresh = newId("item");
          itemIds.set(i.id, fresh);
          return { ...structuredClone(i), id: fresh, thread_id: id, turn_id: turnIds.get(i.turn_id)!, seq: n + 1, parent_id: i.parent_id ? (itemIds.get(i.parent_id) ?? null) : null };
        });
      const thread: Thread = {
        ...parent.thread,
        id,
        title: `${parent.thread.title.replace(/ \(fork\)$/, "")} (fork)`,
        status: "idle",
        created_at: t,
        updated_at: t,
        archived: false,
        unread: false,
        usage: null,
        goal: null,
      };
      ctx.state.threads.set(id, {
        thread,
        turns: parent.turns.slice(0, upto + 1).map((x) => ({ ...x, id: turnIds.get(x.id)!, thread_id: id, checkpoint_before: null, checkpoint_after: null })),
        items,
        nextSeq: items.length + 1,
        workspace: parent.workspace,
        checkpoints: [],
        approveAll: false,
        queued: [],
        running: null,
        pendingApprovals: new Map(),
        pendingQuestions: new Map(),
      });
      ctx.emit("thread.updated", thread);
      return thread;
    },
    "threads.rewind": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (rec.running) fail("conflict", "A turn is running in this thread. Stop it first.");
      const at = rec.turns.findIndex((t) => t.id === p.before_turn_id);
      if (at < 0) fail("invalid", "That part of the conversation is gone already.");
      rewindConversation(ctx, rec, at);
      return {};
    },
  };
}
