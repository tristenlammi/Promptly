import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { projectsApi } from "@/api/projects";
import { TopNav } from "@/components/layout/TopNav";

import { AgentDetail } from "./agentDetail";
import { roleName, shortModel } from "./crewWords";

export { CHANGES_SETTLE_MS, useSettled } from "./agentDetail";

/**
 * One agent of the crew (``/projects/p/:id/agent/:agentId``): its brief, every
 * step it took as it happens, its command output live, what it has changed in
 * its own copy, the reviewer's verdict, and Stop, Re-brief and "Hand to
 * another model". The same view is the crew panel's detail of a job.
 */
export function AgentPage() {
  const { id = "", agentId = "" } = useParams();
  const first = useQuery({ queryKey: ["projects", "agent", agentId], queryFn: () => projectsApi.agent(agentId), retry: false });
  const go = useNavigate();
  const agent = first.data ?? null;
  const job = first.data?.job ?? null;
  return (
    <>
      <TopNav title={agent ? `${roleName(agent.role)}${job ? ` · job ${job.n}` : ""}` : "Projects"} subtitle={agent ? shortModel(agent.model.model_id) : undefined} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4 md:px-5">
          <Link to={`/projects/p/${id}`} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text)]">
            <ArrowLeft className="h-4 w-4" /> Back to the project
          </Link>
          <AgentDetail projectId={id} agentId={agentId} onTellOrchestrator={(draft) => go(`/projects/p/${id}`, { state: { draft } })} />
        </div>
      </div>
    </>
  );
}
