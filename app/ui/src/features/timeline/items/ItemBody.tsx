import { ApprovalCard, PlanCard, QuestionCard } from "@/features/approvals";
import { JobDoneCard } from "@/features/team/JobDoneCard";
import { TeamPlanCard } from "@/features/team/TeamPlanCard";
import { VariantsCard } from "@/features/team/VariantsCard";
import type { Item } from "@/protocol";
import { Command } from "./Command";
import { FileRead, Search, Web } from "./Explore";
import { FileChange } from "./FileChange";
import { AssistantMessage, Reasoning } from "./Messages";
import { GoalNote } from "./GoalNote";
import { HelperRun, isDelegation } from "./HelperRun";
import { ErrorNote, NoticeNote } from "./Notes";
import { SubAgent } from "./SubAgent";
import { Todos } from "./Todos";
import { Tool } from "./Tool";
import { UserMessage } from "./UserMessage";

/** One item, drawn for its kind. Approvals, questions and plans are the approvals feature's; a team's plan is the team feature's. */
export function ItemBody({ item, superseded }: { item: Item; superseded?: boolean }) {
  switch (item.kind.type) {
    case "user_message":
      return <UserMessage item={item} />;
    case "assistant_message":
      return <AssistantMessage item={item} />;
    case "reasoning":
      return <Reasoning item={item} />;
    case "command":
      return <Command item={item} />;
    case "file_change":
      return <FileChange item={item} />;
    case "file_read":
      return <FileRead item={item} />;
    case "search":
      return <Search item={item} />;
    case "web":
      return <Web item={item} />;
    case "tool":
      return isDelegation(item) ? <HelperRun item={item} /> : <Tool item={item} />;
    case "todos":
      return <Todos item={item} superseded={superseded} />;
    case "sub_agent":
      return <SubAgent item={item} />;
    case "plan":
      return <PlanCard item={item} />;
    case "approval":
      return <ApprovalCard item={item} />;
    case "question":
      return <QuestionCard item={item} />;
    case "error":
      return <ErrorNote item={item} />;
    case "notice":
      return <NoticeNote item={item} />;
    case "goal":
      return <GoalNote item={item} />;
    case "team_plan":
      return <TeamPlanCard item={item} />;
    case "job_done":
      return <JobDoneCard item={item} />;
    case "variants":
      return <VariantsCard item={item} />;
  }
}
