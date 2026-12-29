import { ArrowUp, CornerDownRight, FlaskConical, ListEnd, Paperclip, Square, Target } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Badge, Callout, IconButton, toast, Tooltip } from "@/components/ui";
import { href } from "@/app/router";
import { isAway } from "@/lib/away";
import { isBrowserChat } from "@/lib/browserChat";
import { cn } from "@/lib/cn";
import { useRegisterCommands } from "@/lib/commands";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { isTouch } from "@/lib/touch";
import { formatChord, useChord, useShortcut } from "@/lib/keys";
import {
  OTHER_COMPUTER,
  isProviderReady,
  updateUiSettings,
  useIsOnline,
  useProvider,
  useProviders,
  useProvidersStore,
  useRunningTurn,
  useThread,
  useUiSetting,
  useThreadSummary,
} from "@/stores";
import { COMPOSER_ACTIONS, COMPOSER_SETTINGS } from "./actions";
import { attachFile } from "./attachments";
import { ContextRow } from "./ContextRow";
import { handover, useTeam } from "@/features/team/team";
import { GoalStrip, hasOpenGoal } from "./GoalStrip";
import { addMention, clearDraft, getDraft, setDraft, setDraftText, useComposerStore } from "./draftStore";
import { MessageInput } from "./MessageInput";
import { relativeInside } from "@/lib/paths";
import { buildParts, mentionToken } from "./parts";
import { AccessPicker, EffortPicker, ModelPicker, ModePicker, PlansPicker, type ModelChoice } from "./Pickers";
import { QueueChips } from "./QueueChips";
import { StatusLine } from "./StatusLine";
import { currentModel, providerProblem, updateThread } from "./threadSettings";
import { useThreadCommands } from "./useThreadCommands";
import type { SlashCommand } from "@/protocol";

/**
 * Where the person talks to the agent: the message box with its `@` and `/` lists and
 * pictures, send / queue / stop, the pickers for model, thinking, mode and access, and a
 * status line. One draft per thread, kept across switches and reloads.
 */
export function Composer({ threadId, side = false, beside }: { threadId: string; side?: boolean; beside?: Beside }) {
  return <ComposerView key={threadId} threadId={threadId} side={side} beside={beside} />;
}

/** The message box of the chat beside the browser's pages (`side` too). */
export interface Beside {
  placeholder: string;
  /** Asked right before a message goes: text for the agent that goes with it. */
  before: () => Promise<string | null>;
  /** What goes with the message, over the box. */
  row?: ReactNode;
  models?: ModelChoice;
}

const NO_COMMANDS: SlashCommand[] = [];
const NOT_IN_A_SIDE_CHAT = ["side"];

/**
 * `side`: the message box of a side chat. It sits beside the thread's own, so it claims none
 * of the thread's shortcuts or palette commands, and leaves out mode and access (a side chat
 * answers; anything that would change something asks first).
 */
function ComposerView({ threadId, side, beside }: { threadId: string; side: boolean; beside?: Beside }) {
  const providers = useProviders();
  const before = beside?.before;
  const thread = useThread(threadId);
  const browsing = isBrowserChat(thread);
  // A helper's access is that of the thread it works for: it is shown, and changed, as that.
  const lead = useThreadSummary(thread?.helper?.of);
  const team = useTeam(thread);
  const provider = useProvider(thread?.provider_id);
  // The agent is on another computer, which is off or not connected.
  const away = !provider && thread?.provider_id === OTHER_COMPUTER;
  const providersReady = useProvidersStore((s) => s.status === "ready");
  const running = !!useRunningTurn(threadId);
  const online = useIsOnline();
  // A phone's keyboard has no Shift+Enter, so there Enter is a new line and the button sends.
  const enterSends = useUiSetting<boolean>(COMPOSER_SETTINGS.enterSends, true) && !isTouch;
  const steerFirst = useUiSetting<boolean>(COMPOSER_SETTINGS.steerFirst, false);
  const steerChord = useChord(COMPOSER_ACTIONS.steer);
  const hasContent = useComposerStore((s) => {
    const d = s.drafts[threadId];
    return !!d && (!!d.text.trim() || d.attachments.length > 0 || !!d.elements?.length || !!d.snippets?.length);
  });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const providerName = provider?.name ?? "This agent";
  const model = thread ? currentModel(thread, provider) : undefined;
  const imagesAllowed = !!model?.images && !!provider?.capabilities.images;
  const problem = thread && providersReady ? providerProblem(provider, thread.provider_id) : null;
  const refusal = !online ? `Not connected to ${isAway() ? "your computer" : "the engine"}. Your message is kept; send it when the connection is back.` : problem;

  const focus = useCallback(() => {
    const t = textareaRef.current;
    if (!t) return;
    t.focus({ preventScroll: true });
    t.setSelectionRange(t.value.length, t.value.length);
  }, []);

  // Not under a finger: it would bring the keyboard up over what was opened to be read.
  useEffect(() => {
    if (!isTouch) focus();
  }, [focus]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  useShortcut(COMPOSER_ACTIONS.focus, () => {
    if (side) return false;
    focus();
  });

  /** Sends the draft: starts a turn, or waits behind the running one; with `steer`, hands it
   *  to the running turn when the agent can take it (else it waits, and a line says so). */
  const send = useCallback(async (steer = false, quiet = false) => {
    const d = getDraft(threadId);
    if (refusal) {
      setSendError(null);
      return;
    }
    if (d.attachments.some((a) => a.status === "reading" || a.status === "uploading")) {
      setNotice("Wait a moment: an attachment is still being saved.");
      return;
    }
    if (d.attachments.some((a) => a.status === "error")) {
      setNotice("Remove what couldn't be attached, then send.");
      return;
    }
    const parts = buildParts(d.text, d.mentions, d.attachments, d.elements, d.snippets);
    if (!parts.length) return;
    clearDraft(threadId);
    setSendError(null);
    setNotice(null);
    try {
      // After the words of the person, which name the chat.
      const page = await before?.();
      if (page) parts.push({ type: "text", text: page });
      // "@helper task" with nothing attached goes straight to that helper.
      const direct = !steer && parts.length === 1 && parts[0]!.type === "text" ? handover(d.text, team) : null;
      if (direct) {
        await call("team.hand", { thread_id: threadId, helper: direct.helper, task: direct.task });
        return;
      }
      const res = await call("turns.start", { thread_id: threadId, input: parts, ...(steer ? { steer: true } : {}) });
      if (steer && !quiet && !res.steered && res.queued) setNotice(`${providerName} can't take a message in the middle of a turn, so it waits its turn.`);
      for (const a of d.attachments) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    } catch (e) {
      const now = getDraft(threadId);
      if (!now.text.trim() && !now.attachments.length && !now.elements?.length && !now.snippets?.length) setDraft(threadId, d);
      else
        setDraft(threadId, {
          text: `${d.text.trimEnd()}\n\n${now.text}`,
          mentions: [...d.mentions, ...now.mentions.filter((m) => !d.mentions.some((x) => x.path === m.path))],
          attachments: [...d.attachments, ...now.attachments],
          elements: [...(d.elements ?? []), ...(now.elements ?? [])],
          snippets: [...(d.snippets ?? []), ...(now.snippets ?? [])],
        });
      setSendError(errorMessage(e));
    }
  }, [threadId, refusal, providerName, team, before]);

  const stop = useCallback(async () => {
    try {
      await call("turns.interrupt", { thread_id: threadId });
    } catch (e) {
      toast.error("Couldn't stop", { description: errorMessage(e) });
    }
  }, [threadId]);

  /** The next model of the thread's agent, round again after the last. Takes effect from the
   *  next turn, like the picker. */
  const cycleModel = useCallback(() => {
    const models = provider?.models ?? [];
    if (!thread || models.length < 2) return false;
    const at = models.findIndex((m) => m.id === currentModel(thread, provider)?.id);
    const next = models[(at + 1) % models.length]!;
    void updateThread(threadId, { model: next.id }).then((ok) => {
      if (ok) toast(`Model: ${next.name}`, { duration: 2000 });
    });
  }, [thread, provider, threadId]);
  useShortcut(COMPOSER_ACTIONS.cycleModel, () => (side ? false : cycleModel()));

  const cycleMode = useCallback(() => {
    if (!thread) return;
    void updateThread(threadId, { mode: thread.mode === "build" ? "plan" : "build" });
  }, [thread, threadId]);

  /** Starts a goal in the box: the agent's own `/goal`, with the condition left to write. */
  const canGoal = !!provider?.capabilities.goals && !side;
  const startGoal = useCallback(() => {
    const d = getDraft(threadId);
    if (!d.text.trimStart().startsWith("/goal")) setDraftText(threadId, `/goal ${d.text}`);
    focus();
  }, [threadId, focus]);

  const runningRef = useRef(running);
  runningRef.current = running;
  const canGoalRef = useRef(canGoal);
  canGoalRef.current = canGoal;
  useRegisterCommands(
    side ? [] : [
      {
        id: "composer.goal",
        title: "Set a goal (keep going until it is met)",
        group: "Chat",
        keywords: ["goal", "until done", "loop", "autonomous"],
        when: () => canGoalRef.current,
        run: startGoal,
      },
      { id: "composer.stop", title: "Stop the agent", group: "Chat", when: () => runningRef.current, run: () => void stop() },
      {
        id: "composer.clearDraft",
        title: "Clear the message being written",
        group: "Chat",
        run: () => {
          clearDraft(threadId);
          focus();
        },
      },
      {
        id: "composer.toggleEnter",
        title: enterSends ? "Message box: Enter adds a new line (Shift+Enter sends)" : "Message box: Enter sends (Shift+Enter adds a new line)",
        group: "General",
        keywords: ["composer", "enter", "send", "newline"],
        run: () => updateUiSettings({ composer: { enterSends: !enterSends } }),
      },
      {
        id: "composer.toggleSteerFirst",
        title: steerFirst ? "While a turn runs: messages wait their turn (queue)" : "While a turn runs: messages go into the turn (steer)",
        group: "General",
        keywords: ["composer", "steer", "queue", "mid-turn", "interrupt"],
        run: () => updateUiSettings({ composer: { steerFirst: !steerFirst } }),
      },
      { id: "composer.cycleModel", title: "Switch to the next model", group: "Chat", shortcut: COMPOSER_ACTIONS.cycleModel, run: () => void cycleModel() },
      { id: "composer.focus", title: "Focus the message box", group: "Chat", shortcut: COMPOSER_ACTIONS.focus, run: focus },
    ],
    [threadId, stop, focus, enterSends, steerFirst, cycleModel, side, startGoal],
  );

  const insertMention = (path: string, isDir: boolean) => {
    addMention(threadId, { path, isDir });
    const t = textareaRef.current;
    const text = getDraft(threadId).text;
    const at = t ? t.selectionStart : text.length;
    const before = text.slice(0, at);
    const pad = before && !/\s$/.test(before) ? " " : "";
    setDraftText(threadId, `${before}${pad}${mentionToken(path)} ${text.slice(at)}`);
  };

  const addFiles = async (files: File[], dropped: boolean) => {
    const refused: string[] = [];
    for (const f of files) {
      if (f.type.startsWith("image/")) {
        if (!imagesAllowed) {
          refused.push(`${model?.name ?? "This model"} can't read pictures. Pick a model that can, then add it again.`);
          continue;
        }
        const why = attachFile(threadId, f);
        if (why) refused.push(why);
        continue;
      }
      // A file dropped from the project's own folder is pointed at where it is; any other
      // file (a spec, a log, a PDF from somewhere else) is attached to the message.
      const abs = dropped ? (f as File & { path?: string }).path : undefined;
      const rel = abs && thread ? relativeInside(thread.workspace.path, abs) : null;
      if (rel) {
        insertMention(rel, false);
        continue;
      }
      const why = attachFile(threadId, f);
      if (why) refused.push(why);
    }
    if (refused.length) setNotice(refused.join(" "));
    focus();
  };

  const onDragOver = (e: DragEvent) => {
    if (![...e.dataTransfer.types].some((t) => t === "Files" || t === "text/plain")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  };

  const onDrop = (e: DragEvent) => {
    setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) {
      e.preventDefault();
      void addFiles(files, true);
      return;
    }
    const text = e.dataTransfer.getData("text/plain").trim();
    if (text && thread && !text.includes("\n")) {
      const rel = /^([a-z]:[\\/]|\/)/i.test(text) ? relativeInside(thread.workspace.path, text) : null;
      if (rel) {
        e.preventDefault();
        insertMention(rel, false);
      }
    }
  };

  const placeholder = running
    ? "Add a message; it is sent when this turn ends"
    : beside
      ? beside.placeholder
      : side
      ? "Ask about this chat…"
      : `Ask ${provider?.name ?? "the agent"}… @ for files, / for skills and commands`;
  // What Enter does while a turn runs, and what the second button does instead.
  const steersNow = running && steerFirst && !!provider?.capabilities.steer;
  const sendLabel = !running ? "Send" : steersNow ? "Send into this turn" : "Queue message";
  const otherLabel = steersNow ? "Queue message" : "Send into this turn";
  const sendDisabled = !hasContent || !!refusal;
  const caps = provider?.capabilities;
  const { commands: slashCommands, refresh: refreshCommands } = useThreadCommands(threadId, caps?.slash_commands ?? NO_COMMANDS);

  return (
    <div className="@container/composer mx-auto w-full max-w-3xl px-4 pb-3 pt-1 max-[720px]:flex max-[720px]:flex-col max-[720px]:px-3" data-side-composer={side || undefined}>
      <QueueChips threadId={threadId} />
      {/* With no agent ready at all, the thread view's setup callout says it once. */}
      {(refusal && (away || !(online && providersReady && !providers.some(isProviderReady)))) || sendError ? (
        <Callout
          tone={refusal && online ? "warning" : "danger"}
          className="mb-2 py-2"
          title={refusal ? (!online ? "Offline" : away ? "Your other computer isn't connected" : "Can't send with this agent yet") : "Couldn't send"}
          action={
            refusal && online && !away ? (
              <a href={href({ name: "settings", section: "providers" })} className="text-xs font-medium text-accent-text hover:underline focus-ring rounded-xs">
                Agent settings
              </a>
            ) : null
          }
        >
          {refusal ?? sendError}
          {refusal && online && (provider?.sign_in_hint ?? provider?.install_hint)?.command ? (
            <>
              {" "}Run <code className="rounded-xs bg-subtle px-1 font-mono text-2xs text-fg">{(provider?.sign_in_hint ?? provider?.install_hint)!.command}</code> in a terminal, then look again.
            </>
          ) : null}
        </Callout>
      ) : null}
      {thread && !side ? <GoalStrip thread={thread} running={running} /> : null}
      <div
        className={cn(
          "relative rounded-box border border-border bg-surface px-2 pb-1.5 pt-2 shadow-sm transition-colors",
          "focus-within:border-highlight",
          // On a phone it lies where the bar does, in its form (frame.css).
          "ph-box",
          dragging && "border-highlight bg-subtle",
        )}
        onDragOver={onDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        {beside?.row ? (
          <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1.5 pt-0.5 has-[[role=listitem]:only-child]:flex-nowrap">
            <span className="shrink-0 text-xs text-fg-muted">Looking at</span>
            <div className="contents" aria-label="Sent along" role="list">
              {beside.row}
            </div>
          </div>
        ) : null}
        <ContextRow threadId={threadId} onRemoved={focus} />
        <MessageInput
          threadId={threadId}
          textareaRef={textareaRef}
          placeholder={placeholder}
          enterSends={enterSends}
          running={running}
          providerName={provider?.name ?? "Agent"}
          slashCommands={browsing ? NO_COMMANDS : slashCommands}
          helpers={team}
          onSlashOpen={refreshCommands}
          hideAppCommands={side ? NOT_IN_A_SIDE_CHAT : undefined}
          canCycleMode={!!caps?.plan_mode && !side}
          onSend={() => void send(running && steerFirst, true)}
          onSteer={() => void send(!steerFirst)}
          onStop={() => void stop()}
          onCycleMode={cycleMode}
          onPasteFiles={(files) => void addFiles(files, false)}
        />
        {notice ? (
          <p role="status" className="px-1 pt-1 text-xs text-warning-text">
            {notice}
          </p>
        ) : null}
        <div className="mt-1 flex min-w-0 items-center gap-0.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
            {thread ? (
              <>
                {thread.provider_id === "fake" ? <DemoMark /> : null}
                <ModelPicker thread={thread} provider={provider} choice={beside?.models} keep={!!beside} />
                <EffortPicker thread={thread} provider={provider} />
                {side ? null : <ModePicker thread={thread} provider={provider} />}
                {side ? null : <PlansPicker thread={thread} />}
                {side ? null : <AccessPicker thread={lead ?? thread} provider={provider} />}
              </>
            ) : null}
          </div>
          {thread ? (
            <>
              {canGoal && !hasOpenGoal(thread) ? (
                <IconButton label="Set a goal: keep going until it is met" icon={<Target />} onClick={startGoal} />
              ) : null}
              <IconButton label="Attach a picture or a file" icon={<Paperclip />} onClick={() => fileInput.current?.click()} />
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                data-testid="composer-file-input"
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  void addFiles(files, false);
                }}
              />
            </>
          ) : null}
          {running ? (
            <IconButton
              label="Stop (Esc)"
              icon={<Square className="fill-current !size-3" />}
              variant="secondary"
              disabled={caps ? !caps.interrupt : false}
              onClick={() => void stop()}
            />
          ) : null}
          {running && hasContent ? (
            <IconButton
              label={`${otherLabel} (${steerChord ? formatChord(steerChord).join("+") : "no shortcut"})`}
              aria-label={otherLabel}
              icon={steersNow ? <ListEnd /> : <CornerDownRight />}
              variant="secondary"
              disabled={sendDisabled}
              onClick={() => void send(!steerFirst)}
            />
          ) : null}
          {!running || hasContent ? (
            <IconButton
              label={isTouch ? sendLabel : `${sendLabel} (${enterSends ? "Enter" : "Shift+Enter"})`}
              aria-label={sendLabel}
              icon={<ArrowUp />}
              variant="primary"
              disabled={sendDisabled}
              onClick={() => void send(running && steerFirst, true)}
            />
          ) : null}
        </div>
      </div>
      {thread && !side ? <StatusLine thread={thread} /> : null}
    </div>
  );
}

/** A quiet mark: this thread talks to the scripted demo agent, not a real one. */
function DemoMark() {
  return (
    <Tooltip content="A scripted agent for trying the app: no sign-in, it only changes files it names and runs nothing for real." side="top">
      <span tabIndex={0} className="rounded-sm focus-ring">
        <Badge tone="neutral" icon={<FlaskConical />}>
          Demo agent
        </Badge>
      </span>
    </Tooltip>
  );
}