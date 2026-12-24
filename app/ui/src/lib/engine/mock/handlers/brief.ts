import type { Connector, Playbook, Preference, ProjectBrief, ShelfItem, SkillInfo } from "@/protocol";
import { fail, type HandlerContext, type HandlerGroup } from "./common";

type Methods = "brief.clip" | "brief.get" | "brief.remember" | "brief.forget" | "brief.set_shelf" | "brief.set_playbooks" | "brief.set_skill" | "brief.set_connectors";

/** The skills the mock finds on its pretend computer. */
const SKILLS: Omit<SkillInfo, "on">[] = [
  { name: "pdf-forms", description: "Fill in PDF forms. Use when a PDF has fields to complete.", source: "user", path: "/home/sam/.claude/skills/pdf-forms", native_to: ["claude"] },
  { name: "release", description: "How a release of this project is cut. Use before tagging a version.", source: "project", path: "/home/sam/code/acme-web/.agents/skills/release", native_to: ["codex"] },
];

/** The person's preferences, the project's shelf and its playbooks. The mock keeps them in memory. */
export function briefHandlers(ctx: HandlerContext): HandlerGroup<Methods> {
  const everywhere: Preference[] = [{ at: Date.now() - 172_800_000, text: "Keep answers short, and say what you could not check.", everywhere: true }];
  const own = new Map<string, { preferences: Preference[]; shelf: ShelfItem[]; playbooks: Playbook[]; off: string[]; connectors: Connector[] }>();
  const of = (projectId: string) => {
    if (!ctx.state.projects.some((p) => p.id === projectId)) fail("not_found", "That project no longer exists.");
    let kept = own.get(projectId);
    if (!kept) {
      kept = { preferences: [], shelf: [], playbooks: [], off: [], connectors: [] };
      own.set(projectId, kept);
    }
    return kept;
  };
  const all = (projectId: string): ProjectBrief => {
    const kept = of(projectId);
    return {
      preferences: [...everywhere, ...kept.preferences].sort((a, b) => b.at - a.at),
      shelf: kept.shelf,
      playbooks: kept.playbooks,
      skills: SKILLS.map((s) => ({ ...s, on: !kept.off.includes(s.name) })),
      connectors: kept.connectors,
    };
  };
  const absolute = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
  return {
    "brief.clip": ({ project_id, title, text }) => {
      if (!text.trim()) fail("invalid", "There is no text to save.");
      const kept = of(project_id);
      const folder = `/home/sam/.local/share/promptly/memory/${project_id}/clips`;
      if (!kept.shelf.some((s) => s.path === folder)) kept.shelf.push({ path: folder, note: "Pieces of web pages, saved from the browser.", exists: true, is_dir: true, bytes: 0 });
      const name = `${title.trim() || "Clip"}.md`;
      return { path: `${folder}/${name}`, name };
    },
    "brief.get": ({ project_id }) => all(project_id),
    "brief.remember": ({ project_id, text, everywhere: wide }) => {
      const words = text.trim();
      if (!words) fail("invalid", "Say what to remember.");
      const kept = of(project_id);
      const list = wide ? everywhere : kept.preferences;
      if (!list.some((p) => p.text.toLowerCase() === words.toLowerCase())) list.push({ at: Date.now(), text: words.slice(0, 600), everywhere: !!wide });
      return all(project_id);
    },
    "brief.forget": ({ project_id, at }) => {
      const kept = of(project_id);
      kept.preferences = kept.preferences.filter((p) => p.at !== at);
      const i = everywhere.findIndex((p) => p.at === at);
      if (i >= 0) everywhere.splice(i, 1);
      return all(project_id);
    },
    "brief.set_shelf": ({ project_id, shelf }) => {
      const kept = of(project_id);
      if (shelf.length > 40) fail("invalid", "That is too much for the shelf: 40 files or folders at most.");
      const next: ShelfItem[] = [];
      for (const item of shelf) {
        const path = item.path.trim();
        if (!path) fail("invalid", "A shelf item needs a file or folder.");
        if (!absolute(path)) fail("invalid", `"${path}" is not a full path. Give the whole path of the file or folder.`);
        if (/(^|[\\/])\.env(\.|$)|\.(pem|key)$/i.test(path)) fail("invalid", `"${path}" looks like a file that holds secrets, which agents are not given.`);
        if (next.some((n) => n.path === path)) continue;
        const isDir = !/\.[A-Za-z0-9]{1,5}$/.test(path);
        next.push({ path, note: (item.note ?? "").trim().slice(0, 300), exists: true, is_dir: isDir, bytes: isDir ? 0 : 18_432 });
      }
      kept.shelf = next;
      return all(project_id);
    },
    "brief.set_connectors": ({ project_id, connectors }) => {
      const kept = of(project_id);
      const next = connectors.map((c) => ({ name: c.name.trim(), command: c.command.trim(), args: c.args ?? [], env: (c.env ?? []).map((e) => e.trim()), on: c.on ?? true }));
      next.forEach((c, i) => {
        if (!/^[A-Za-z0-9_-]{1,60}$/.test(c.name)) fail("invalid", 'A connector\'s name is letters, digits, dashes and underscores, like "github".');
        if (["team", "project", "preview"].includes(c.name)) fail("invalid", `"${c.name}" is a name the app uses itself. Pick another.`);
        if (next.findIndex((d) => d.name === c.name) !== i) fail("invalid", `Two connectors are called "${c.name}".`);
        if (!c.command) fail("invalid", `Say which program "${c.name}" starts.`);
        for (const e of c.env) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(e)) fail("invalid", `"${e}" is not the name of an environment variable. Give the variable's name, like GITHUB_TOKEN, not its value.`);
      });
      kept.connectors = next;
      return all(project_id);
    },
    "brief.set_skill": ({ project_id, name, on }) => {
      const kept = of(project_id);
      kept.off = kept.off.filter((n) => n !== name);
      if (!on) kept.off.push(name);
      return all(project_id);
    },
    "brief.set_playbooks": ({ project_id, playbooks }) => {
      const kept = of(project_id);
      const next = playbooks.map((p) => ({ name: p.name.trim(), when: p.when.trim(), text: p.text.trim() }));
      next.forEach((p, i) => {
        if (!/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(p.name)) fail("invalid", 'A playbook\'s name is lower-case letters, digits and dashes, like "review-checklist".');
        if (next.findIndex((q) => q.name === p.name) !== i) fail("invalid", `Two playbooks are called "${p.name}".`);
        if (!p.when) fail("invalid", `Say when "${p.name}" is to be used: agents decide by that.`);
        if (!p.text) fail("invalid", `The playbook "${p.name}" is empty.`);
      });
      kept.playbooks = next;
      return all(project_id);
    },
  };
}
