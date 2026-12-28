// Generated from crates/protocol by scripts/gen-protocol.sh. Do not edit.
import type { AgentEntry } from "./generated/AgentEntry";
import type { AgentsListParams } from "./generated/AgentsListParams";
import type { AgentsListResult } from "./generated/AgentsListResult";
import type { AgentsRemoveParams } from "./generated/AgentsRemoveParams";
import type { AgentsSaveParams } from "./generated/AgentsSaveParams";
import type { AppInfo } from "./generated/AppInfo";
import type { BriefClipParams } from "./generated/BriefClipParams";
import type { BriefClipped } from "./generated/BriefClipped";
import type { BriefConnectorsParams } from "./generated/BriefConnectorsParams";
import type { BriefForgetParams } from "./generated/BriefForgetParams";
import type { BriefPlaybooksParams } from "./generated/BriefPlaybooksParams";
import type { BriefRef } from "./generated/BriefRef";
import type { BriefRememberParams } from "./generated/BriefRememberParams";
import type { BriefShelfParams } from "./generated/BriefShelfParams";
import type { BriefSkillParams } from "./generated/BriefSkillParams";
import type { BrowserAskedEvent } from "./generated/BrowserAskedEvent";
import type { BrowserChatParams } from "./generated/BrowserChatParams";
import type { BrowserPlacedParams } from "./generated/BrowserPlacedParams";
import type { CheckpointsDiffParams } from "./generated/CheckpointsDiffParams";
import type { CheckpointsListParams } from "./generated/CheckpointsListParams";
import type { CheckpointsListResult } from "./generated/CheckpointsListResult";
import type { CheckpointsRestoreParams } from "./generated/CheckpointsRestoreParams";
import type { CheckpointsRestoreResult } from "./generated/CheckpointsRestoreResult";
import type { CommitsSinceParams } from "./generated/CommitsSinceParams";
import type { CommitsSinceResult } from "./generated/CommitsSinceResult";
import type { DiffResult } from "./generated/DiffResult";
import type { Empty } from "./generated/Empty";
import type { FilePathParams } from "./generated/FilePathParams";
import type { FilesChangedEvent } from "./generated/FilesChangedEvent";
import type { FilesGrepParams } from "./generated/FilesGrepParams";
import type { FilesGrepResult } from "./generated/FilesGrepResult";
import type { FilesListParams } from "./generated/FilesListParams";
import type { FilesListResult } from "./generated/FilesListResult";
import type { FilesOpenParams } from "./generated/FilesOpenParams";
import type { FilesReadResult } from "./generated/FilesReadResult";
import type { FilesSearchParams } from "./generated/FilesSearchParams";
import type { FilesSearchResult } from "./generated/FilesSearchResult";
import type { FilesWriteParams } from "./generated/FilesWriteParams";
import type { GitBranchesResult } from "./generated/GitBranchesResult";
import type { GitCheckoutParams } from "./generated/GitCheckoutParams";
import type { GitCommitParams } from "./generated/GitCommitParams";
import type { GitCommitResult } from "./generated/GitCommitResult";
import type { GitDiffParams } from "./generated/GitDiffParams";
import type { GitOutput } from "./generated/GitOutput";
import type { GitPathsParams } from "./generated/GitPathsParams";
import type { GitPullRequest } from "./generated/GitPullRequest";
import type { GitPullRequestParams } from "./generated/GitPullRequestParams";
import type { GitPullRequestResult } from "./generated/GitPullRequestResult";
import type { GitPushResult } from "./generated/GitPushResult";
import type { GitRef } from "./generated/GitRef";
import type { GitStatus } from "./generated/GitStatus";
import type { Issue } from "./generated/Issue";
import type { IssueFixParams } from "./generated/IssueFixParams";
import type { IssueMergeResult } from "./generated/IssueMergeResult";
import type { IssueRef } from "./generated/IssueRef";
import type { IssuesChangedEvent } from "./generated/IssuesChangedEvent";
import type { IssuesListResult } from "./generated/IssuesListResult";
import type { IssuesRef } from "./generated/IssuesRef";
import type { IssuesReporterResult } from "./generated/IssuesReporterResult";
import type { Job } from "./generated/Job";
import type { JobLimitParams } from "./generated/JobLimitParams";
import type { JobLimitResult } from "./generated/JobLimitResult";
import type { JobMergeResult } from "./generated/JobMergeResult";
import type { JobRef } from "./generated/JobRef";
import type { JobRun } from "./generated/JobRun";
import type { JobRunRef } from "./generated/JobRunRef";
import type { JobSaveParams } from "./generated/JobSaveParams";
import type { JobsChangedEvent } from "./generated/JobsChangedEvent";
import type { JobsListResult } from "./generated/JobsListResult";
import type { JobsRef } from "./generated/JobsRef";
import type { MapForgetParams } from "./generated/MapForgetParams";
import type { MapRef } from "./generated/MapRef";
import type { MapRefreshResult } from "./generated/MapRefreshResult";
import type { MapStatusResult } from "./generated/MapStatusResult";
import type { McpAddParams } from "./generated/McpAddParams";
import type { McpListParams } from "./generated/McpListParams";
import type { McpListResult } from "./generated/McpListResult";
import type { McpRemoveParams } from "./generated/McpRemoveParams";
import type { MemoryFile } from "./generated/MemoryFile";
import type { MemoryListParams } from "./generated/MemoryListParams";
import type { MemoryListResult } from "./generated/MemoryListResult";
import type { MemoryReadParams } from "./generated/MemoryReadParams";
import type { MemoryReadResult } from "./generated/MemoryReadResult";
import type { MemoryWriteParams } from "./generated/MemoryWriteParams";
import type { Plugin } from "./generated/Plugin";
import type { PluginAddParams } from "./generated/PluginAddParams";
import type { PluginRef } from "./generated/PluginRef";
import type { PluginSignInResult } from "./generated/PluginSignInResult";
import type { PluginUpdateParams } from "./generated/PluginUpdateParams";
import type { PluginsAskedEvent } from "./generated/PluginsAskedEvent";
import type { PluginsChangedEvent } from "./generated/PluginsChangedEvent";
import type { PluginsListResult } from "./generated/PluginsListResult";
import type { PreviewAnswerParams } from "./generated/PreviewAnswerParams";
import type { PreviewCommandEvent } from "./generated/PreviewCommandEvent";
import type { PreviewOpenParams } from "./generated/PreviewOpenParams";
import type { PreviewOpenResult } from "./generated/PreviewOpenResult";
import type { Project } from "./generated/Project";
import type { ProjectBrief } from "./generated/ProjectBrief";
import type { ProjectIcon } from "./generated/ProjectIcon";
import type { ProjectRef } from "./generated/ProjectRef";
import type { ProjectsAddParams } from "./generated/ProjectsAddParams";
import type { ProjectsListResult } from "./generated/ProjectsListResult";
import type { ProjectsPlansParams } from "./generated/ProjectsPlansParams";
import type { ProjectsRemoveResult } from "./generated/ProjectsRemoveResult";
import type { ProjectsUpdateParams } from "./generated/ProjectsUpdateParams";
import type { ProjectsUsageParams } from "./generated/ProjectsUsageParams";
import type { ProjectsUsageResult } from "./generated/ProjectsUsageResult";
import type { ProvidersListResult } from "./generated/ProvidersListResult";
import type { ProvidersUpdateParams } from "./generated/ProvidersUpdateParams";
import type { ProvidersUsageResult } from "./generated/ProvidersUsageResult";
import type { RateLimits } from "./generated/RateLimits";
import type { RunningListResult } from "./generated/RunningListResult";
import type { RunningStartParams } from "./generated/RunningStartParams";
import type { RunningStartResult } from "./generated/RunningStartResult";
import type { RunningStopParams } from "./generated/RunningStopParams";
import type { Settings } from "./generated/Settings";
import type { SettingsUpdateParams } from "./generated/SettingsUpdateParams";
import type { TeamGrantsParams } from "./generated/TeamGrantsParams";
import type { TeamGrantsResult } from "./generated/TeamGrantsResult";
import type { TeamHandParams } from "./generated/TeamHandParams";
import type { TeamPlanAnswerParams } from "./generated/TeamPlanAnswerParams";
import type { TeamRevokeParams } from "./generated/TeamRevokeParams";
import type { TeamVariantAnswerParams } from "./generated/TeamVariantAnswerParams";
import type { TeamVariantPictureParams } from "./generated/TeamVariantPictureParams";
import type { TeamVariantPictureResult } from "./generated/TeamVariantPictureResult";
import type { Terminal } from "./generated/Terminal";
import type { TerminalAttachResult } from "./generated/TerminalAttachResult";
import type { TerminalExitedEvent } from "./generated/TerminalExitedEvent";
import type { TerminalListParams } from "./generated/TerminalListParams";
import type { TerminalListResult } from "./generated/TerminalListResult";
import type { TerminalOpenParams } from "./generated/TerminalOpenParams";
import type { TerminalOutputEvent } from "./generated/TerminalOutputEvent";
import type { TerminalRef } from "./generated/TerminalRef";
import type { TerminalResizeParams } from "./generated/TerminalResizeParams";
import type { TerminalWriteParams } from "./generated/TerminalWriteParams";
import type { Thread } from "./generated/Thread";
import type { ThreadDeleted } from "./generated/ThreadDeleted";
import type { ThreadItemDeltaEvent } from "./generated/ThreadItemDeltaEvent";
import type { ThreadItemEvent } from "./generated/ThreadItemEvent";
import type { ThreadQueuedEvent } from "./generated/ThreadQueuedEvent";
import type { ThreadRef } from "./generated/ThreadRef";
import type { ThreadResetEvent } from "./generated/ThreadResetEvent";
import type { ThreadTurnEvent } from "./generated/ThreadTurnEvent";
import type { ThreadsCommandsResult } from "./generated/ThreadsCommandsResult";
import type { ThreadsCreateParams } from "./generated/ThreadsCreateParams";
import type { ThreadsDeleteParams } from "./generated/ThreadsDeleteParams";
import type { ThreadsForkParams } from "./generated/ThreadsForkParams";
import type { ThreadsGetResult } from "./generated/ThreadsGetResult";
import type { ThreadsListParams } from "./generated/ThreadsListParams";
import type { ThreadsListResult } from "./generated/ThreadsListResult";
import type { ThreadsRewindParams } from "./generated/ThreadsRewindParams";
import type { ThreadsUpdateParams } from "./generated/ThreadsUpdateParams";
import type { TurnsAnswerParams } from "./generated/TurnsAnswerParams";
import type { TurnsApproveParams } from "./generated/TurnsApproveParams";
import type { TurnsAttachParams } from "./generated/TurnsAttachParams";
import type { TurnsAttachResult } from "./generated/TurnsAttachResult";
import type { TurnsInterruptParams } from "./generated/TurnsInterruptParams";
import type { TurnsQueuedParams } from "./generated/TurnsQueuedParams";
import type { TurnsReadAttachmentParams } from "./generated/TurnsReadAttachmentParams";
import type { TurnsReadAttachmentResult } from "./generated/TurnsReadAttachmentResult";
import type { TurnsStartParams } from "./generated/TurnsStartParams";
import type { TurnsStartResult } from "./generated/TurnsStartResult";
import type { WorkspaceParams } from "./generated/WorkspaceParams";

/** Every request the UI can make: its params and what comes back. */
export interface Methods {
  "app.info": { params: Empty; result: AppInfo };
  "preview.answer": { params: PreviewAnswerParams; result: Empty };
  "preview.open": { params: PreviewOpenParams; result: PreviewOpenResult };
  "settings.get": { params: Empty; result: Settings };
  "settings.update": { params: SettingsUpdateParams; result: Settings };
  "providers.usage": { params: Empty; result: ProvidersUsageResult };
  "providers.list": { params: Empty; result: ProvidersListResult };
  "providers.refresh": { params: Empty; result: ProvidersListResult };
  "providers.update": { params: ProvidersUpdateParams; result: ProvidersListResult };
  "projects.usage": { params: ProjectsUsageParams; result: ProjectsUsageResult };
  "projects.list": { params: Empty; result: ProjectsListResult };
  "projects.add": { params: ProjectsAddParams; result: Project };
  "projects.update": { params: ProjectsUpdateParams; result: Project };
  "projects.remove": { params: ProjectRef; result: ProjectsRemoveResult };
  "projects.main": { params: ProjectRef; result: Thread };
  "projects.plans": { params: ProjectsPlansParams; result: Project };
  "projects.icon": { params: ProjectRef; result: ProjectIcon };
  "threads.list": { params: ThreadsListParams; result: ThreadsListResult };
  "threads.create": { params: ThreadsCreateParams; result: Thread };
  "threads.get": { params: ThreadRef; result: ThreadsGetResult };
  "threads.update": { params: ThreadsUpdateParams; result: Thread };
  "threads.delete": { params: ThreadsDeleteParams; result: Empty };
  "threads.commands": { params: ThreadRef; result: ThreadsCommandsResult };
  "threads.side": { params: ThreadRef; result: Thread };
  "threads.fork": { params: ThreadsForkParams; result: Thread };
  "threads.rewind": { params: ThreadsRewindParams; result: Empty };
  "turns.start": { params: TurnsStartParams; result: TurnsStartResult };
  "turns.interrupt": { params: TurnsInterruptParams; result: Empty };
  "turns.approve": { params: TurnsApproveParams; result: Empty };
  "turns.answer": { params: TurnsAnswerParams; result: Empty };
  "turns.attach": { params: TurnsAttachParams; result: TurnsAttachResult };
  "turns.read_attachment": { params: TurnsReadAttachmentParams; result: TurnsReadAttachmentResult };
  "turns.cancel_queued": { params: TurnsQueuedParams; result: Empty };
  "turns.send_queued": { params: TurnsQueuedParams; result: TurnsStartResult };
  "turns.queue_first": { params: TurnsQueuedParams; result: Empty };
  "checkpoints.list": { params: CheckpointsListParams; result: CheckpointsListResult };
  "checkpoints.diff": { params: CheckpointsDiffParams; result: DiffResult };
  "checkpoints.restore": { params: CheckpointsRestoreParams; result: CheckpointsRestoreResult };
  "checkpoints.commits_since": { params: CommitsSinceParams; result: CommitsSinceResult };
  "git.status": { params: GitRef; result: GitStatus };
  "git.diff": { params: GitDiffParams; result: DiffResult };
  "git.branches": { params: GitRef; result: GitBranchesResult };
  "git.checkout": { params: GitCheckoutParams; result: GitStatus };
  "git.init": { params: GitRef; result: GitStatus };
  "git.stage": { params: GitPathsParams; result: GitStatus };
  "git.unstage": { params: GitPathsParams; result: GitStatus };
  "git.discard": { params: GitPathsParams; result: GitStatus };
  "git.commit": { params: GitCommitParams; result: GitCommitResult };
  "git.push": { params: GitRef; result: GitPushResult };
  "git.pull": { params: GitRef; result: GitOutput };
  "git.fetch": { params: GitRef; result: GitOutput };
  "git.pull_request": { params: GitRef; result: GitPullRequestResult };
  "git.create_pull_request": { params: GitPullRequestParams; result: GitPullRequest };
  "files.list": { params: FilesListParams; result: FilesListResult };
  "files.read": { params: FilePathParams; result: FilesReadResult };
  "files.write": { params: FilesWriteParams; result: Empty };
  "files.search": { params: FilesSearchParams; result: FilesSearchResult };
  "files.grep": { params: FilesGrepParams; result: FilesGrepResult };
  "files.open": { params: FilesOpenParams; result: Empty };
  "files.watch": { params: WorkspaceParams; result: Empty };
  "files.unwatch": { params: WorkspaceParams; result: Empty };
  "terminal.open": { params: TerminalOpenParams; result: Terminal };
  "terminal.list": { params: TerminalListParams; result: TerminalListResult };
  "terminal.attach": { params: TerminalRef; result: TerminalAttachResult };
  "terminal.write": { params: TerminalWriteParams; result: Empty };
  "terminal.resize": { params: TerminalResizeParams; result: Empty };
  "terminal.close": { params: TerminalRef; result: Empty };
  "mcp.list": { params: McpListParams; result: McpListResult };
  "mcp.add": { params: McpAddParams; result: Empty };
  "mcp.remove": { params: McpRemoveParams; result: Empty };
  "agents.list": { params: AgentsListParams; result: AgentsListResult };
  "agents.save": { params: AgentsSaveParams; result: AgentEntry };
  "agents.remove": { params: AgentsRemoveParams; result: Empty };
  "team.variant_answer": { params: TeamVariantAnswerParams; result: Empty };
  "team.variant_picture": { params: TeamVariantPictureParams; result: TeamVariantPictureResult };
  "team.plan_answer": { params: TeamPlanAnswerParams; result: Empty };
  "team.grants": { params: TeamGrantsParams; result: TeamGrantsResult };
  "team.revoke": { params: TeamRevokeParams; result: TeamGrantsResult };
  "team.hand": { params: TeamHandParams; result: TurnsStartResult };
  "memory.list": { params: MemoryListParams; result: MemoryListResult };
  "memory.read": { params: MemoryReadParams; result: MemoryReadResult };
  "memory.write": { params: MemoryWriteParams; result: MemoryFile };
  "map.status": { params: MapRef; result: MapStatusResult };
  "map.refresh": { params: MapRef; result: MapRefreshResult };
  "map.forget_decision": { params: MapForgetParams; result: Empty };
  "brief.clip": { params: BriefClipParams; result: BriefClipped };
  "brief.get": { params: BriefRef; result: ProjectBrief };
  "brief.remember": { params: BriefRememberParams; result: ProjectBrief };
  "brief.forget": { params: BriefForgetParams; result: ProjectBrief };
  "brief.set_shelf": { params: BriefShelfParams; result: ProjectBrief };
  "brief.set_playbooks": { params: BriefPlaybooksParams; result: ProjectBrief };
  "brief.set_connectors": { params: BriefConnectorsParams; result: ProjectBrief };
  "brief.set_skill": { params: BriefSkillParams; result: ProjectBrief };
  "browser.chat": { params: BrowserChatParams; result: Thread };
  "browser.placed": { params: BrowserPlacedParams; result: Empty };
  "issues.list": { params: IssuesRef; result: IssuesListResult };
  "issues.refresh": { params: IssuesRef; result: IssuesListResult };
  "issues.fix": { params: IssueFixParams; result: Issue };
  "issues.dismiss": { params: IssueRef; result: Issue };
  "issues.merge": { params: IssueRef; result: IssueMergeResult };
  "issues.reporter": { params: Empty; result: IssuesReporterResult };
  "jobs.list": { params: JobsRef; result: JobsListResult };
  "jobs.limit": { params: JobLimitParams; result: JobLimitResult };
  "jobs.save": { params: JobSaveParams; result: Job };
  "jobs.remove": { params: JobRef; result: JobsListResult };
  "jobs.run": { params: JobRef; result: JobsListResult };
  "jobs.dismiss": { params: JobRunRef; result: JobRun };
  "jobs.merge": { params: JobRunRef; result: JobMergeResult };
  "running.start": { params: RunningStartParams; result: RunningStartResult };
  "running.list": { params: Empty; result: RunningListResult };
  "running.stop": { params: RunningStopParams; result: Empty };
  "plugins.list": { params: Empty; result: PluginsListResult };
  "plugins.add": { params: PluginAddParams; result: Plugin };
  "plugins.connect": { params: PluginRef; result: Plugin };
  "plugins.sign_in": { params: PluginRef; result: PluginSignInResult };
  "plugins.update": { params: PluginUpdateParams; result: Plugin };
  "plugins.remove": { params: PluginRef; result: PluginsListResult };
}

/** Every event the engine pushes, and what it carries. */
export interface Events {
  "preview.command": PreviewCommandEvent;
  "browser.asked": BrowserAskedEvent;
  "settings.changed": Settings;
  "providers.changed": ProvidersListResult;
  "providers.limits": RateLimits;
  "projects.changed": ProjectsListResult;
  "thread.updated": Thread;
  "thread.deleted": ThreadDeleted;
  "thread.turn": ThreadTurnEvent;
  "thread.item": ThreadItemEvent;
  "thread.item_delta": ThreadItemDeltaEvent;
  "thread.queued": ThreadQueuedEvent;
  "thread.reset": ThreadResetEvent;
  "git.changed": GitStatus;
  "files.changed": FilesChangedEvent;
  "terminal.output": TerminalOutputEvent;
  "terminal.exited": TerminalExitedEvent;
  "issues.changed": IssuesChangedEvent;
  "jobs.changed": JobsChangedEvent;
  "plugins.changed": PluginsChangedEvent;
  "plugins.asked": PluginsAskedEvent;
}

export type MethodName = keyof Methods;
export type EventName = keyof Events;

export const METHOD_NAMES = [
  "app.info",
  "preview.answer",
  "preview.open",
  "settings.get",
  "settings.update",
  "providers.usage",
  "providers.list",
  "providers.refresh",
  "providers.update",
  "projects.usage",
  "projects.list",
  "projects.add",
  "projects.update",
  "projects.remove",
  "projects.main",
  "projects.plans",
  "projects.icon",
  "threads.list",
  "threads.create",
  "threads.get",
  "threads.update",
  "threads.delete",
  "threads.commands",
  "threads.side",
  "threads.fork",
  "threads.rewind",
  "turns.start",
  "turns.interrupt",
  "turns.approve",
  "turns.answer",
  "turns.attach",
  "turns.read_attachment",
  "turns.cancel_queued",
  "turns.send_queued",
  "turns.queue_first",
  "checkpoints.list",
  "checkpoints.diff",
  "checkpoints.restore",
  "checkpoints.commits_since",
  "git.status",
  "git.diff",
  "git.branches",
  "git.checkout",
  "git.init",
  "git.stage",
  "git.unstage",
  "git.discard",
  "git.commit",
  "git.push",
  "git.pull",
  "git.fetch",
  "git.pull_request",
  "git.create_pull_request",
  "files.list",
  "files.read",
  "files.write",
  "files.search",
  "files.grep",
  "files.open",
  "files.watch",
  "files.unwatch",
  "terminal.open",
  "terminal.list",
  "terminal.attach",
  "terminal.write",
  "terminal.resize",
  "terminal.close",
  "mcp.list",
  "mcp.add",
  "mcp.remove",
  "agents.list",
  "agents.save",
  "agents.remove",
  "team.variant_answer",
  "team.variant_picture",
  "team.plan_answer",
  "team.grants",
  "team.revoke",
  "team.hand",
  "memory.list",
  "memory.read",
  "memory.write",
  "map.status",
  "map.refresh",
  "map.forget_decision",
  "brief.clip",
  "brief.get",
  "brief.remember",
  "brief.forget",
  "brief.set_shelf",
  "brief.set_playbooks",
  "brief.set_connectors",
  "brief.set_skill",
  "browser.chat",
  "browser.placed",
  "issues.list",
  "issues.refresh",
  "issues.fix",
  "issues.dismiss",
  "issues.merge",
  "issues.reporter",
  "jobs.list",
  "jobs.limit",
  "jobs.save",
  "jobs.remove",
  "jobs.run",
  "jobs.dismiss",
  "jobs.merge",
  "running.start",
  "running.list",
  "running.stop",
  "plugins.list",
  "plugins.add",
  "plugins.connect",
  "plugins.sign_in",
  "plugins.update",
  "plugins.remove",
] as const satisfies readonly MethodName[];

export const EVENT_NAMES = [
  "preview.command",
  "browser.asked",
  "settings.changed",
  "providers.changed",
  "providers.limits",
  "projects.changed",
  "thread.updated",
  "thread.deleted",
  "thread.turn",
  "thread.item",
  "thread.item_delta",
  "thread.queued",
  "thread.reset",
  "git.changed",
  "files.changed",
  "terminal.output",
  "terminal.exited",
  "issues.changed",
  "jobs.changed",
  "plugins.changed",
  "plugins.asked",
] as const satisfies readonly EventName[];
