import { registerCommand } from "@/lib/commands";
import { runGitCommand, type GitCommand } from "./commandBus";

const COMMANDS: { id: string; title: string; cmd: GitCommand; keywords: string[] }[] = [
  { id: "git.commit", title: "Git: Commit", cmd: "commit", keywords: ["stage", "message"] },
  { id: "git.commitAll", title: "Git: Commit all changes", cmd: "commitAll", keywords: ["stage", "everything"] },
  { id: "git.push", title: "Git: Push", cmd: "push", keywords: ["publish", "upload"] },
  { id: "git.pull", title: "Git: Pull", cmd: "pull", keywords: ["fast-forward", "update"] },
  { id: "git.fetch", title: "Git: Fetch", cmd: "fetch", keywords: ["remote"] },
  { id: "git.createBranch", title: "Git: Create branch", cmd: "branch", keywords: ["new", "checkout", "switch"] },
  { id: "git.createPullRequest", title: "Git: Create pull request", cmd: "pullRequest", keywords: ["pr", "github"] },
];

/** Registers the palette commands for the app's life (they open the Git tab when needed). */
for (const c of COMMANDS) {
  registerCommand({ id: c.id, title: c.title, group: "Git", keywords: c.keywords, run: () => runGitCommand(c.cmd) });
}
