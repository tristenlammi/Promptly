import type { MapDecision } from "@/protocol";
import type { HandlerContext, HandlerGroup } from "./common";

/** The project's map. The mock has no code to read: it answers with a small, steady picture. */
export function mapHandlers(ctx: HandlerContext): HandlerGroup<"map.status" | "map.refresh" | "map.forget_decision"> {
  const decisions = new Map<string, MapDecision[]>();
  const noted = new Map<string, number>();
  const AREAS = 14;
  const of = (projectId: string): MapDecision[] => {
    let list = decisions.get(projectId);
    if (!list) {
      list = [
        { at: Date.now() - 3_600_000, text: "Plans are shown before any work starts, because that was asked for." },
        { at: Date.now() - 86_400_000, text: "Storage stays in SQLite: one file, no server to run." },
      ];
      decisions.set(projectId, list);
    }
    return list;
  };
  return {
    "map.status": ({ project_id }) => {
      const project = ctx.state.projects.find((p) => p.id === project_id);
      const done = noted.get(project_id) ?? 9;
      return {
        files: 212,
        lines: 31840,
        areas: AREAS,
        noted: done,
        unnoted: ["src/features/timeline", "src/features/composer", "src/lib/engine", "src/stores", "scripts"].slice(0, AREAS - done),
        decisions: of(project_id),
        has_agent: !!project?.setup?.memory,
        writing: false,
      };
    },
    "map.refresh": ({ project_id }) => {
      const before = noted.get(project_id) ?? 9;
      noted.set(project_id, AREAS);
      return { started: before < AREAS };
    },
    "map.forget_decision": ({ project_id, at }) => {
      decisions.set(
        project_id,
        of(project_id).filter((d) => d.at !== at),
      );
      return {};
    },
  };
}
