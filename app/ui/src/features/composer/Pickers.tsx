import { Brain, Check, ChevronDown, CircleArrowUp, ClipboardList, FastForward, Hammer, Plus, ShieldAlert, ShieldCheck, ShieldHalf, SlidersHorizontal, Sparkles } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Button, ConfirmDialog, Popover } from "@/components/ui";
import { createThreadAndOpen } from "@/app/actions";
import { isAway } from "@/lib/away";
import { cn } from "@/lib/cn";
import { PLANS_INFO, PLANS_ORDER, setPlansMode, useProposedPlan } from "@/features/team/plans";
import { useCoordinates } from "@/features/team/team";
import type { Access, Mode, PlansMode, ProviderInfo, Thread } from "@/protocol";
import { canUpdateHere, runUpdate, versionNumber } from "@/components/providers";
import { OTHER_COMPUTER, updateUiSettings, useChatProviders, useProject, useProviders, useProvidersStore, useUiSetting } from "@/stores";
import { COMPOSER_SETTINGS } from "./actions";
import { OptionList, type OptionGroup, type OptionItem } from "./OptionList";
import {
  ACCESS_INFO,
  ACCESS_ORDER,
  currentEffort,
  currentModel,
  EFFORT_LABELS,
  MODE_INFO,
  modelLabel,
  modelPatch,
  providerShortProblem,
  updateThread,
} from "./threadSettings";

/** The compact button a picker opens from. */
function PickerTrigger({
  icon,
  label,
  title,
  tone,
  keep,
  ...rest
}: {
  icon: ReactNode;
  label: ReactNode;
  /** What it is, for the accessible name: "Model: Claude Opus". */
  title: string;
  tone?: "warning" | "accent";
  /** Its words stay in a narrow box too. */
  keep?: boolean;
} & ComponentProps<"button">) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={title}
      title={title}
      icon={icon}
      className={cn(
        "max-w-full min-w-0 gap-1 px-1.5 font-normal",
        tone === "warning" && "text-warning-text hover:text-warning-text",
        tone === "accent" && "text-accent-text hover:text-accent-text",
      )}
      {...rest}
    >
      <span className={cn("min-w-0 truncate", !keep && "@max-[520px]/composer:hidden")}>{label}</span>
      <ChevronDown className="!size-3 opacity-60" />
    </Button>
  );
}

/** Of another agent's models, how many are listed before "Show N more". */
export const OTHER_MODELS_SHOWN = 3;

/** The models of another agent that are listed: its default first, then the next few; all of them on request. */
export function shownModels<M extends { is_default: boolean }>(models: readonly M[], all: boolean): M[] {
  if (all || models.length <= OTHER_MODELS_SHOWN + 1) return [...models];
  const first = models.filter((m) => m.is_default);
  const rest = models.filter((m) => !m.is_default);
  return [...first, ...rest].slice(0, OTHER_MODELS_SHOWN);
}

/** How a model is chosen in the chat beside the browser's pages. */
export interface ModelChoice {
  /** The agents that can be used there. */
  fits: (p: ProviderInfo) => boolean;
  onOther: (provider: string, model: string | null) => void;
  /** Has new chats start with this one. Missing when they do already. */
  standard?: () => void;
}

interface PickerProps {
  thread: Thread;
  provider: ProviderInfo | undefined;
}

/** "Version 2.1.356 is out": where a missing model is looked for. */
function updateItem(p: ProviderInfo | undefined, updating: string | null): OptionItem[] {
  if (!p?.update) return [];
  const have = versionNumber(p.version);
  const here = canUpdateHere(p);
  return [
    {
      id: `${p.id}:update`,
      label: updating === p.id ? `Updating ${p.name}…` : here ? `Update ${p.name} to ${p.update.version}` : `${p.name} ${p.update.version} is out`,
      description: `${have ? `You have ${have}. ` : ""}New models often need the newest version.`,
      icon: <CircleArrowUp />,
      tone: "warning",
      aside: true,
      disabled: !here || !!updating,
      onSelect: () => void runUpdate(p),
    },
  ];
}

/** Model, grouped by agent. Another agent's model starts a new thread: a thread keeps its agent. */
export function ModelPicker({ thread, provider, choice, keep }: PickerProps & { choice?: ModelChoice; keep?: boolean }) {
  const [open, setOpen] = useState(false);
  // The other agents whose every model is listed.
  const [all, setAll] = useState<Record<string, boolean>>({});
  const here = useProviders();
  const anywhere = useChatProviders();
  const providers = choice ? anywhere : here;
  const updating = useProvidersStore((s) => s.updating);
  const model = currentModel(thread, provider);
  const others = providers.filter((p) => p.id !== thread.provider_id && (!choice || choice.fits(p)));
  const start = (provider_id: string, to?: string) => (choice ? choice.onOther(provider_id, to ?? null) : void createThreadAndOpen(thread.project_id, { provider_id, model: to }));

  const groups: OptionGroup[] = [];
  const own = provider ?? providers.find((p) => p.id === thread.provider_id);
  groups.push({
    id: `p-${thread.provider_id}`,
    heading: own?.name ?? (thread.provider_id === OTHER_COMPUTER ? "Your other computer isn't connected" : thread.provider_id),
    note: own && providerShortProblem(own) ? providerShortProblem(own) : undefined,
    items: [...updateItem(own, updating), ...(own?.models ?? []).map((m) => ({
      id: `${thread.provider_id}:${m.id}`,
      label: m.name,
      description: m.description ?? undefined,
      hint: m.is_default ? "Default" : undefined,
      selected: m.id === model?.id,
      onSelect: () => {
        setOpen(false);
        if (m.id !== model?.id || thread.model !== m.id) void updateThread(thread.id, modelPatch(thread, m));
      },
    }))],
  });
  if (others.length) {
    groups.push({
      id: "others-note",
      note: choice ? "Another agent's model starts a new chat here." : `A thread keeps its agent. Picking another agent's model starts a new thread in this project.`,
      items: [],
    });
  }
  for (const p of others) {
    const problem = providerShortProblem(p);
    const items =
      p.models.length === 0
        ? [
            {
              id: `${p.id}:new`,
              label: `New thread with ${p.name}`,
              icon: <Plus />,
              description: problem ?? undefined,
              disabled: !!problem,
              onSelect: () => {
                setOpen(false);
                start(p.id);
              },
            },
          ]
        : shownModels(p.models, !!all[p.id]).map((m) => ({
            id: `${p.id}:${m.id}`,
            label: m.name,
            description: problem ?? undefined,
            hint: problem ? undefined : choice ? "New chat" : "New thread",
            disabled: !p.installed || !!p.problem,
            onSelect: () => {
              setOpen(false);
              start(p.id, m.id);
            },
          }));
    const hidden = p.models.length - shownModels(p.models, !!all[p.id]).length;
    if (hidden > 0)
      items.push({
        id: `${p.id}:more`,
        label: `Show ${hidden} more ${hidden === 1 ? "model" : "models"}`,
        icon: <ChevronDown />,
        description: undefined,
        hint: undefined,
        disabled: false,
        onSelect: () => setAll((a) => ({ ...a, [p.id]: true })),
      });
    groups.push({ id: `p-${p.id}`, heading: problem ? `${p.name} · ${problem}` : p.name, items: [...updateItem(p, updating), ...items] });
  }

  if (choice?.standard) {
    groups.unshift({
      id: "standard",
      items: [
        {
          id: "standard:set",
          label: `Start new chats with ${modelLabel(thread, provider)}`,
          icon: <Check />,
          onSelect: () => {
            setOpen(false);
            choice.standard?.();
          },
        },
      ],
    });
  }

  const label = modelLabel(thread, provider);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      className="w-80 max-w-[calc(100vw-16px)]"
      trigger={<PickerTrigger keep={keep} icon={<Sparkles />} label={label} title={`Model: ${label}`} />}
    >
      <OptionList label="Model" groups={groups} />
    </Popover>
  );
}

/** Thinking effort: only the levels the model lists. Renders nothing when it has none. */
export function EffortPicker({ thread, provider }: PickerProps) {
  const [open, setOpen] = useState(false);
  const model = currentModel(thread, provider);
  const effort = currentEffort(thread, model);
  if (!model || !effort) return null;
  const groups: OptionGroup[] = [
    {
      id: "effort",
      heading: "Thinking",
      items: model.efforts.map((e) => ({
        id: e,
        label: EFFORT_LABELS[e],
        hint: e === model.default_effort ? "Default" : undefined,
        selected: e === effort,
        onSelect: () => {
          setOpen(false);
          if (e !== thread.effort) void updateThread(thread.id, { effort: e });
        },
      })),
    },
  ];
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      className="w-52"
      trigger={<PickerTrigger icon={<Brain />} label={EFFORT_LABELS[effort]} title={`Thinking: ${EFFORT_LABELS[effort]}`} />}
    >
      <OptionList label="Thinking" groups={groups} />
    </Popover>
  );
}

const MODE_ICONS: Record<Mode, ReactNode> = { build: <Hammer />, plan: <ClipboardList /> };

/** Build or Plan: only when the agent can plan. */
export function ModePicker({ thread, provider }: PickerProps) {
  const [open, setOpen] = useState(false);
  if (!provider?.capabilities.plan_mode) return null;
  const groups: OptionGroup[] = [
    {
      id: "mode",
      heading: "Mode",
      note: "Shift+Tab in the message box switches too.",
      items: (["build", "plan"] as Mode[]).map((m) => ({
        id: m,
        label: MODE_INFO[m].label,
        description: MODE_INFO[m].line,
        icon: MODE_ICONS[m],
        selected: thread.mode === m,
        onSelect: () => {
          setOpen(false);
          if (m !== thread.mode) void updateThread(thread.id, { mode: m });
        },
      })),
    },
  ];
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      className="w-72"
      trigger={
        <PickerTrigger
          icon={MODE_ICONS[thread.mode]}
          label={MODE_INFO[thread.mode].label}
          title={`Mode: ${MODE_INFO[thread.mode].label}`}
          tone={thread.mode === "plan" ? "accent" : undefined}
        />
      }
    >
      <OptionList label="Mode" groups={groups} />
    </Popover>
  );
}

const PLANS_ICONS: Record<PlansMode, ReactNode> = { hands_off: <FastForward />, fine_tune: <SlidersHorizontal /> };

/** Whether the orchestrator's plans start by themselves. Only where there is one; it holds for the whole project. */
export function PlansPicker({ thread }: { thread: Thread }) {
  const [open, setOpen] = useState(false);
  const project = useProject(thread.project_id);
  const leads = useCoordinates(thread.id);
  const waiting = useProposedPlan(thread.id);
  if (!project || !leads) return null;
  const now = project.setup.plans;
  const groups: OptionGroup[] = [
    {
      id: "plans",
      heading: "Plans",
      note: waiting && now === "fine_tune" ? "For every chat in this project. The plan waiting here starts when you switch to Hands-off." : "For every chat in this project.",
      items: PLANS_ORDER.map((m) => ({
        id: m,
        label: PLANS_INFO[m].label,
        description: PLANS_INFO[m].line,
        icon: PLANS_ICONS[m],
        selected: now === m,
        onSelect: () => {
          setOpen(false);
          if (m !== now) void setPlansMode(project.id, m, thread.id);
        },
      })),
    },
  ];
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      className="w-80 max-w-[calc(100vw-16px)]"
      trigger={<PickerTrigger icon={PLANS_ICONS[now]} label={PLANS_INFO[now].label} title={`Plans: ${PLANS_INFO[now].label}`} />}
    >
      <OptionList label="Plans" groups={groups} />
    </Popover>
  );
}

const ACCESS_ICONS: Record<Access, ReactNode> = {
  supervised: <ShieldCheck />,
  auto_edit: <ShieldHalf />,
  full_access: <ShieldAlert />,
};

/** How much the agent may do without asking. Full access asks for a yes the first time. */
export function AccessPicker({ thread }: PickerProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [wantsConfirm, setWantsConfirm] = useState(false);
  // The dialog opens once the popover has closed and handed focus back to its button (Radix
  // does that on a timer); opened sooner, that hand-back takes the focus away from the dialog.
  useEffect(() => {
    if (open || !wantsConfirm) return;
    const t = setTimeout(() => {
      setWantsConfirm(false);
      setConfirming(true);
    }, 0);
    return () => clearTimeout(t);
  }, [open, wantsConfirm]);
  const confirmed = useUiSetting<boolean>(COMPOSER_SETTINGS.fullAccessConfirmed, false);

  const pick = (a: Access) => {
    setOpen(false);
    if (a === thread.access) return;
    if (a === "full_access" && !confirmed) {
      setWantsConfirm(true);
      return;
    }
    void updateThread(thread.id, { access: a });
  };

  const groups: OptionGroup[] = [
    {
      id: "access",
      heading: "Access",
      // Never asking is turned on at the computer only; the engine holds to that too.
      items: ACCESS_ORDER.filter((a) => a !== "full_access" || !isAway() || thread.access === a).map((a) => ({
        id: a,
        label: ACCESS_INFO[a].label,
        description: ACCESS_INFO[a].line,
        icon: ACCESS_ICONS[a],
        tone: a === "full_access" ? "warning" : undefined,
        selected: thread.access === a,
        onSelect: () => pick(a),
      })),
    },
  ];
  const info = ACCESS_INFO[thread.access];
  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="top"
        className="w-80 max-w-[calc(100vw-16px)]"
        trigger={
          <PickerTrigger
            icon={ACCESS_ICONS[thread.access]}
            label={info.label}
            title={`Access: ${info.label}`}
            tone={thread.access === "full_access" ? "warning" : undefined}
          />
        }
      >
        <OptionList label="Access" groups={groups} />
      </Popover>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Give the agent full access?"
        description="It will edit files and run any command without asking you first, including commands that delete things or reach the internet. You can switch back at any time; it applies from the next message."
        confirmLabel="Allow full access"
        destructive
        onConfirm={async () => {
          if (await updateThread(thread.id, { access: "full_access" })) {
            updateUiSettings({ composer: { fullAccessConfirmed: true } });
          }
        }}
      />
    </>
  );
}
