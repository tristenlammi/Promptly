import type { RunningServer } from "@/protocol";
import { PROJECT_IDS } from "../seed";
import { fail, type HandlerContext, type HandlerGroup } from "./common";

/** What the mock's agents "left running": one dev server for the notes demo, one elsewhere. */
function seeded(): RunningServer[] {
  return [
    { pid: 4312, port: 5173, url: "http://localhost:5173", name: "node", command: "node node_modules/vite/bin/vite.js --port 5173 --strictPort", project_id: PROJECT_IDS.notes },
    { pid: 9120, port: 3000, url: "http://localhost:3000", name: "node", command: "node node_modules/next/dist/bin/next dev --port 3000", project_id: PROJECT_IDS.acme },
  ];
}

/** The servers agents started, and stopping one. The mock keeps them in memory. */
export function runningHandlers(ctx: HandlerContext): HandlerGroup<"running.list" | "running.stop" | "running.start"> {
  let servers = seeded();
  return {
    "running.list": () => ({ servers: servers.map((s) => ({ ...s })) }),
    "running.start": ({ project_id }) => {
      const project = ctx.state.projects.find((p) => p.id === project_id) ?? fail("not_found", "That project no longer exists.");
      if (!project.setup.main_thread) fail("invalid", "Open the project's Main chat once first.");
      if (project.setup.app_kind === "cli" && project.setup.run_command) return { url: null, terminal: project.setup.run_command };
      const running = servers.find((s) => s.project_id === project_id && s.command.startsWith("run:"));
      if (running) return { url: running.url };
      const port = 5400 + servers.length;
      servers.push({ pid: 7000 + servers.length, port, url: `http://localhost:${port}`, name: "node", command: `run: ${project.setup.run_command ?? "the folder's page"}`, project_id });
      return { url: `http://localhost:${port}` };
    },
    "running.stop": ({ pid, port }) => {
      const it = (s: RunningServer) => s.pid === pid && (pid !== 0 || s.port === port);
      if (!servers.some(it)) fail("not_found", "That program is not one this app started, or it has ended already.");
      servers = servers.filter((s) => !it(s));
      return {};
    },
  };
}
