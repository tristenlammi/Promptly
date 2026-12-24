import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, ConfirmDialog, Field, Input, SegmentedControl, Select, Switch, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Access, Effort, Mode, ProviderInfo, Settings } from "@/protocol";
import { updateSettings, updateUiSettings, useProviders, useSettings, useUiSetting } from "@/stores";
import { CUSTOM_EDITOR, KNOWN_EDITORS, editorChoice } from "./editors";
import { getShell } from "./shell";
import { promptly, usePromptlyStore, useProjectsOn } from "@/features/promptly";
import { useWebStore, web } from "@/features/browser/store";
import { isBrowserChat } from "@/lib/browserChat";
import { plural } from "@/lib/format";
import { useThreadsStore } from "@/stores/threads";
import { useRunWorkspace } from "@/components/providers";
import { LendModels } from "./LendModels";
import { Row, SectionTitle } from "./ui";

/** The sentinel for "no choice": Radix items cannot have an empty value. */
const NONE = "__none__";

const ACCESS_LINES: Record<Access, string> = {
  supervised: "Supervised: the agent asks before it runs a command or changes a file.",
  auto_edit: "Auto-edit: the agent works freely in its own folder (edits, builds, tests, deletes), and asks before installing, going online or touching anything outside.",
  full_access: "Full access: the agent runs commands and changes files without asking. It can do anything you can do on this computer.",
};

const MODE_LINES: Record<Mode, string> = {
  build: "Build: the agent goes ahead and does the work.",
  plan: "Plan: the agent writes a plan first and waits for your yes before it changes anything.",
};

export function GeneralSection() {
  const s = useSettings();
  const providers = useProviders();
  const on = useProjectsOn();
  if (!s) return null;
  return (
    <>
      <SectionTitle title="General" intro="Changes are saved as you make them." />
      <ProjectsSide />
      <PromptlyServer />
      <LendModels />
      <OpenAtLogin />
      <Row label="Notifications" hint="Tell me when an agent finishes or needs me while the window is in the background.">
        <Switch aria-label="Notifications" checked={s.notifications} onChange={(v) => void updateSettings({ notifications: v })} />
      </Row>
      <Row
        label="Keep the computer awake while agents work"
        hint="The computer does not go to sleep by itself while a turn is running, so a long task is not cut off. The screen can still turn off, and closing the lid or choosing Sleep still works."
      >
        <Switch aria-label="Keep the computer awake while agents work" checked={s.keep_awake} onChange={(v) => void updateSettings({ keep_awake: v })} />
      </Row>
      {on ? <ForProjects settings={s} providers={providers} /> : null}
    </>
  );
}

/** How the chats and agents of the projects go about it. */
function ForProjects({ settings: s, providers }: { settings: Settings; providers: ProviderInfo[] }) {
  return (
    <>
      <h2 className="mt-8 border-b border-border pb-2 text-md font-semibold text-fg">In Projects</h2>
      <NewThreadDefaults settings={s} providers={providers} />
      <Row
        label="New threads get their own worktree"
        hint="Each thread works in its own copy of the project (a git worktree), so several agents can work at once without stepping on each other."
      >
        <Switch
          aria-label="New threads get their own worktree"
          checked={s.worktree_by_default}
          onChange={(v) => void updateSettings({ worktree_by_default: v })}
        />
      </Row>
      <Row
        label="Remove old worktrees"
        htmlFor="set-worktree-cleanup"
        hint="An archived thread's worktree is removed by itself after this long without use, but only when nothing would be lost: everything in it is committed, and its commits are merged or pushed. The thread and its conversation stay."
      >
        <Select
          id="set-worktree-cleanup"
          aria-label="Remove old worktrees"
          value={String(s.worktree_cleanup_days)}
          onChange={(v) => void updateSettings({ worktree_cleanup_days: Number(v) })}
          options={[
            { value: "0", label: "Never" },
            ...[3, 7, 14, 30, 90].map((d) => ({ value: String(d), label: `After ${d} days` })),
            ...([0, 3, 7, 14, 30, 90].includes(s.worktree_cleanup_days) ? [] : [{ value: String(s.worktree_cleanup_days), label: `After ${s.worktree_cleanup_days} days` }]),
          ]}
          className="w-40"
        />
      </Row>
      <Row
        label="Carry on after the app was closed"
        hint="If helpers were still working when the app closed, the orchestrator is told when it opens again and picks their work up, and issue fixes that were cut off start again. Off: the orchestrator is told with your next message, and nothing starts by itself."
      >
        <Switch aria-label="Carry on after the app was closed" checked={s.resume_work} onChange={(v) => void updateSettings({ resume_work: v })} />
      </Row>
      <CompactAt saved={s.compact_at_tokens} />
      <Row
        label="Agents can use the preview"
        hint="Agents get tools to open the app they are building in the preview panel, read the page, click, type and read its console, so they can check their own work. Each use asks first unless a permission rule allows it. Only pages on this computer; you see everything they do there."
      >
        <Switch aria-label="Agents can use the preview" checked={s.agent_preview} onChange={(v) => void updateSettings({ agent_preview: v })} />
      </Row>
      <Row
        label="Agents can use the web browser"
        hint="Agents get tools to open web pages in the app's own browser window, read them, click and type, so they can look things up and try things out. You see every page they open. The window keeps its own sign-ins, apart from your everyday browser; agents are never given passwords to type, and nothing is downloaded. Each use asks first unless the chat has full access or a permission rule allows it. Desktop app only."
      >
        <Switch aria-label="Agents can use the web browser" checked={s.agent_browser} onChange={(v) => void updateSettings({ agent_browser: v })} />
      </Row>
      <EditorRow settings={s} />
      <MidTurn />
    </>
  );
}

/** Is an agent of one of the projects at work, or waiting for the person? */
const atWork = () => Object.values(useThreadsStore.getState().byId).filter((t) => !isBrowserChat(t) && (t.status === "running" || t.status === "needs_you")).length;

/** The switch for Projects. Desktop app only. */
function ProjectsSide() {
  const on = useProjectsOn();
  const shell = promptly();
  if (!shell?.useProjects) return null;
  const turn = async (to: boolean) => {
    const n = to ? 0 : atWork();
    if (n) return void toast.error("Projects is still at work", { description: `${plural(n, "chat")} in it ${n === 1 ? "is" : "are"} still running or waiting for you. Finish or stop that first.` });
    try {
      await shell.useProjects?.(to);
      // Its chat is not one for the side of a page any more; the tabs stay.
      if (!to) for (const g of useWebStore.getState().state?.groups ?? []) if (g.project) await web("tie", { group: g.id });
    } catch (e) {
      toast.error("That didn't work", { description: errorMessage(e) });
    }
  };
  return (
    <Row
      label="Projects"
      hint={
        on
          ? "Build software with the AI coding agents on this computer, such as Claude Code. Turning it off hides it and stops its repeat jobs. Your projects and their chats stay where they are."
          : "Build software with the AI coding agents on this computer, such as Claude Code. It gets a place of its own at the top, beside Promptly. It works in folders on this computer, and almost nothing of it goes to your Promptly server."
      }
    >
      <Switch aria-label="Projects" checked={on} onChange={(v) => void turn(v)} />
    </Row>
  );
}

/** The person's Promptly server, shown on the other side of the switch. Desktop app only. */
function PromptlyServer() {
  const server = usePromptlyStore((s) => s.state?.server ?? null);
  const [asking, setAsking] = useState(false);
  if (!server) return null;
  return (
    <Row label="Promptly server" hint={`The app shows ${server}. While it is connected, closing the window keeps the app in the tray, so messages still arrive.`}>
      <Button onClick={() => setAsking(true)}>Disconnect</Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Disconnect ${server}?`}
        description="You are signed out of it on this computer. Nothing on the server changes, and you can connect again."
        confirmLabel="Disconnect"
        onConfirm={async () => {
          await promptly()?.disconnect();
        }}
      />
    </Row>
  );
}

export const COMPACT_MIN = 150_000;
export const COMPACT_MAX = 1_000_000;
const COMPACT_STEP = 50_000;

/** A saved mark, brought inside what the slider can show. */
export function compactMark(saved: number): number {
  if (!Number.isFinite(saved)) return COMPACT_MIN;
  const stepped = Math.round(saved / COMPACT_STEP) * COMPACT_STEP;
  return Math.min(COMPACT_MAX, Math.max(COMPACT_MIN, stepped));
}

/** "150k", "1m": a mark as it is said. */
export function tokensLabel(n: number): string {
  return n >= 1_000_000 ? `${n / 1_000_000}m` : `${Math.round(n / 1000)}k`;
}

/** How long a chat may get before its agent is asked to compact it. */
function CompactAt({ saved }: { saved: number }) {
  const [value, setValue] = useState(() => compactMark(saved));
  // Follow the saved value when it changes elsewhere (another window, a rollback).
  useEffect(() => setValue(compactMark(saved)), [saved]);
  // Saved when the drag ends, not at every step along the way.
  const commit = () => {
    if (value !== saved) void updateSettings({ compact_at_tokens: value });
  };
  return (
    <Row
      label="Compact long conversations"
      htmlFor="set-compact-at"
      hint="When a chat you talk in holds this many tokens, its agent is asked to compact it between turns. Lower keeps each message cheaper; higher keeps more of the conversation word for word. A model that holds less than this is compacted when it is nearly full."
    >
      <div className="flex w-56 items-center gap-3">
        <input
          id="set-compact-at"
          type="range"
          aria-label="Compact long conversations"
          aria-valuetext={`${tokensLabel(value)} tokens`}
          min={COMPACT_MIN}
          max={COMPACT_MAX}
          step={COMPACT_STEP}
          value={value}
          onChange={(e) => setValue(Number(e.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
          className="h-1 min-w-0 flex-1 cursor-pointer rounded-sm accent-accent focus-ring"
        />
        <span className="w-10 text-right text-sm tabular-nums text-fg">{tokensLabel(value)}</span>
      </div>
    </Row>
  );
}

/** What Enter does with a message written while the agent is working. */
function MidTurn() {
  const steerFirst = useUiSetting<boolean>("composer.steerFirst", false);
  return (
    <Row
      label="A message sent while the agent is working"
      hint="Wait: it is sent when the current turn ends. Send now: it goes into the running turn so the agent changes course, with agents that can take it there (Codex today); with the others it waits. The shortcut for the other choice is under Keyboard."
    >
      <SegmentedControl
        aria-label="A message sent while the agent is working"
        value={steerFirst ? "steer" : "queue"}
        onChange={(v) => void updateUiSettings({ composer: { steerFirst: v === "steer" } })}
        segments={[
          { value: "queue", label: "Wait" },
          { value: "steer", label: "Send now" },
        ]}
      />
    </Row>
  );
}

function NewThreadDefaults({ settings: s, providers }: { settings: Settings; providers: ProviderInfo[] }) {
  const installed = providers.filter((p) => p.installed);
  const provider = installed.find((p) => p.id === s.default_provider);
  const model = provider?.models.find((m) => m.id === s.default_model);
  const efforts: Effort[] = model?.efforts.length ? model.efforts : (["minimal", "low", "medium", "high", "xhigh", "max"] as Effort[]);
  const [confirmFull, setConfirmFull] = useState(false);

  return (
    <>
      <Row label="Agent for new threads" htmlFor="set-provider" hint="Only agents installed on this computer are listed. A project can choose its own.">
        <Select
          id="set-provider"
          aria-label="Agent for new threads"
          value={s.default_provider ?? NONE}
          onChange={(v) => void updateSettings({ default_provider: v === NONE ? null : v, default_model: null })}
          options={[
            { value: NONE, label: "Ask each time" },
            ...installed.map((p) => ({ value: p.id, label: p.id === "fake" ? "Demo agent" : p.name })),
          ]}
          className="w-48"
        />
      </Row>
      <Row label="Model" htmlFor="set-model" hint={provider ? undefined : "Choose an agent first."}>
        <Select
          id="set-model"
          aria-label="Model"
          disabled={!provider}
          value={s.default_model ?? NONE}
          onChange={(v) => void updateSettings({ default_model: v === NONE ? null : v })}
          options={[{ value: NONE, label: "The agent's default" }, ...(provider?.models ?? []).map((m) => ({ value: m.id, label: m.name }))]}
          className="w-48"
        />
      </Row>
      <Row label="Thinking effort" htmlFor="set-effort" hint="How hard the model is asked to think. More takes longer and uses more of your plan.">
        <Select
          id="set-effort"
          aria-label="Thinking effort"
          value={s.default_effort ?? NONE}
          onChange={(v) => void updateSettings({ default_effort: v === NONE ? null : v })}
          options={[{ value: NONE, label: "The model's default" }, ...efforts.map((e) => ({ value: e, label: effortLabel(e) }))]}
          className="w-48"
        />
      </Row>
      <Row label="Mode" hint={MODE_LINES[s.default_mode]}>
        <SegmentedControl<Mode>
          aria-label="Mode"
          value={s.default_mode}
          onChange={(v) => void updateSettings({ default_mode: v })}
          segments={[
            { value: "build", label: "Build" },
            { value: "plan", label: "Plan" },
          ]}
        />
      </Row>
      <Row
        label="Access"
        hint={
          <span className={s.default_access === "full_access" ? "text-warning-text" : undefined}>{ACCESS_LINES[s.default_access]}</span>
        }
      >
        <SegmentedControl<Access>
          aria-label="Access"
          value={s.default_access}
          onChange={(v) => {
            if (v === "full_access") setConfirmFull(true);
            else void updateSettings({ default_access: v });
          }}
          segments={[
            { value: "supervised", label: "Supervised" },
            { value: "auto_edit", label: "Auto-edit" },
            { value: "full_access", label: "Full access", icon: <TriangleAlert className="text-warning-text" /> },
          ]}
        />
      </Row>
      <ConfirmDialog
        open={confirmFull}
        onOpenChange={setConfirmFull}
        title="Give new threads full access?"
        description="With full access an agent can run any command and change any file in the project without asking you first. Mistakes can't be taken back one by one, so make sure the project is in git."
        confirmLabel="Use full access"
        destructive
        onConfirm={() => updateSettings({ default_access: "full_access" })}
      />
    </>
  );
}

function effortLabel(e: Effort): string {
  return e === "xhigh" ? "Extra high" : e[0]!.toUpperCase() + e.slice(1);
}

function EditorRow({ settings: s }: { settings: Settings }) {
  const choice = editorChoice(s.editor);
  const [custom, setCustom] = useState(choice === CUSTOM_EDITOR);
  const [text, setText] = useState(choice === CUSTOM_EDITOR ? (s.editor ?? "") : "");
  const [testing, setTesting] = useState(false);
  const workspace = useRunWorkspace();

  // Follow the saved value when it changes elsewhere (another window, a rollback).
  useEffect(() => {
    if (editorChoice(s.editor) === CUSTOM_EDITOR) {
      setCustom(true);
      setText(s.editor ?? "");
    }
  }, [s.editor]);

  const selected = custom ? CUSTOM_EDITOR : choice;
  const commitCustom = () => {
    const v = text.trim();
    if (v && v !== s.editor) void updateSettings({ editor: v });
  };
  const test = async () => {
    if (!workspace) return;
    setTesting(true);
    try {
      await call("files.open", { workspace, path: "", with: "editor", editor: custom ? text.trim() : (s.editor ?? "") });
      toast.success("Asked the editor to open the project folder");
    } catch (e) {
      toast.error("Couldn't open the editor", { description: errorMessage(e) });
    } finally {
      setTesting(false);
    }
  };
  const testable = !!workspace && !!(custom ? text.trim() : s.editor);

  return (
    <>
      <Row label="Editor" htmlFor="set-editor" hint='What "Open in editor" starts.'>
        <div className="flex items-center gap-2">
          <Select
            id="set-editor"
            aria-label="Editor"
            value={selected}
            placeholder="Not chosen"
            onChange={(v) => {
              if (v === CUSTOM_EDITOR) setCustom(true);
              else {
                setCustom(false);
                void updateSettings({ editor: v });
              }
            }}
            options={[...KNOWN_EDITORS, { value: CUSTOM_EDITOR, label: "Custom command" }]}
            className="w-48"
          />
          <Button size="md" loading={testing} disabled={!testable} onClick={() => void test()}>
            Test
          </Button>
        </div>
      </Row>
      {custom ? (
        <div className="border-b border-border-subtle pb-3">
          <Field
            label="Command"
            htmlFor="set-editor-cmd"
            hint={
              <>
                Start with the program, then <code className="font-mono">{"{file}"}</code> where the file's path goes and{" "}
                <code className="font-mono">{"{line}"}</code> where the line number goes, for example{" "}
                <code className="font-mono">{"code --goto {file}:{line}"}</code>.
              </>
            }
          >
            <Input
              id="set-editor-cmd"
              value={text}
              placeholder="code --goto {file}:{line}"
              onChange={(e) => setText(e.target.value)}
              onBlur={commitCustom}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitCustom();
              }}
              className="font-mono"
            />
          </Field>
        </div>
      ) : null}
      {!workspace ? <p className="pb-2 pt-1 text-xs text-fg-subtle">Open a project to try the Test button: it opens that project's folder.</p> : null}
    </>
  );
}

function OpenAtLogin() {
  const shell = getShell();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!shell) return;
    let live = true;
    shell
      .getOpenAtLogin()
      .then((v) => live && setOn(v))
      .catch(() => live && setOn(false));
    return () => {
      live = false;
    };
  }, [shell]);
  if (!shell) return null;
  return (
    <Row label="Open at sign-in" hint="Start the app when you sign in to this computer.">
      <Switch
        aria-label="Open at sign-in"
        checked={!!on}
        disabled={on === null}
        onChange={(v) => {
          setOn(v);
          shell.setOpenAtLogin(v).catch((e: unknown) => {
            setOn(!v);
            toast.error("Couldn't change this", { description: typeof e === "string" ? e : errorMessage(e) });
          });
        }}
      />
    </Row>
  );
}
