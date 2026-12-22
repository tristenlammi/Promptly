import { ChevronDown, GitBranch, GitCompareArrows, History, ListTree, MessageSquare } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Popover } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { Turn } from "@/protocol";
import { reviewableTurns, sameScope, type Scope } from "./scope";
import { turnPrompt, useTurnStats } from "./turnStats";

interface Option {
  scope: Scope;
  icon: ReactNode;
  title: string;
  detail?: ReactNode;
  disabledReason?: string;
}

/** The choice of what to compare: the thread, a turn, or git. A list driven by the arrow keys. */
export function ScopePicker({
  threadId,
  turns,
  scope,
  label,
  isRepo,
  baseBranch,
  onChange,
  onOpen,
}: {
  threadId: string;
  turns: Turn[];
  scope: Scope;
  label: string;
  isRepo: boolean | null;
  baseBranch: string | null;
  onChange: (s: Scope) => void;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const reviewable = useMemo(() => reviewableTurns(turns), [turns]);
  const stats = useTurnStats(threadId, reviewable, open);
  const noTurns = reviewable.length === 0;
  const noCheckpoints = "No saved points yet: they are taken when the agent starts a turn.";
  const notRepo = isRepo === false ? "This folder is not a git repository." : undefined;

  const options: (Option | { heading: string })[] = [
    { scope: { kind: "thread" }, icon: <MessageSquare />, title: "This thread", detail: "Everything since the first turn", disabledReason: noTurns ? noCheckpoints : undefined },
    { scope: { kind: "last" }, icon: <History />, title: "Last turn", disabledReason: noTurns ? noCheckpoints : undefined },
  ];
  if (reviewable.length) {
    options.push({ heading: "Turns" });
    reviewable.forEach((t, i) => {
      const s = stats[t.id];
      const prompt = open ? turnPrompt(threadId, t.id, 70) : "";
      options.push({
        scope: { kind: "turn", turnId: t.id },
        icon: <span className="w-4 text-center font-mono text-2xs text-fg-subtle">{i + 1}</span>,
        title: prompt || `Turn ${i + 1}`,
        detail: (
          <span className="flex items-center gap-1.5">
            {t.status === "running" ? <span className="text-accent-text">running</span> : null}
            {s ? (
              s.files === 0 ? (
                <span>no changes</span>
              ) : (
                <>
                  <span>
                    {s.files} file{s.files === 1 ? "" : "s"}
                  </span>
                  <span className="text-diff-add-fg">+{s.added}</span>
                  <span className="text-diff-del-fg">−{s.removed}</span>
                </>
              )
            ) : null}
          </span>
        ),
      });
    });
  }
  options.push({ heading: "Git" });
  options.push({ scope: { kind: "git-head" }, icon: <GitCompareArrows />, title: "Uncommitted (git)", detail: "The folder against the last commit", disabledReason: notRepo });
  options.push({
    scope: { kind: "git-branch" },
    icon: <GitBranch />,
    title: baseBranch ? `Against ${baseBranch}` : "Against the default branch",
    detail: "What a pull request would show",
    disabledReason: notRepo ?? (isRepo && !baseBranch ? "The repository's default branch isn't known." : undefined),
  });

  const selectable = options.filter((o): o is Option => "scope" in o);
  const current = Math.max(0, selectable.findIndex((o) => sameScope(o.scope, scope)));
  const [active, setActive] = useState(current);
  const listRef = useRef<HTMLDivElement>(null);

  const pick = (o: Option) => {
    if (o.disabledReason) return;
    onChange(o.scope);
    setOpen(false);
  };

  const onKey = (e: KeyboardEvent) => {
    const move = (d: number) => {
      e.preventDefault();
      let i = active;
      for (let n = 0; n < selectable.length; n++) {
        i = (i + d + selectable.length) % selectable.length;
        if (!selectable[i]!.disabledReason) break;
      }
      setActive(i);
      listRef.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "ArrowDown" || e.key === "j") move(1);
    else if (e.key === "ArrowUp" || e.key === "k") move(-1);
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const o = selectable[active];
      if (o) pick(o);
    }
  };

  let idx = -1;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setActive(current);
          onOpen?.();
        }
      }}
      className="w-[min(380px,calc(100vw-24px))] p-1"
      trigger={
        <Button variant="ghost" size="sm" className="min-w-0 max-w-full gap-1 px-1.5 text-sm text-fg" aria-label={`Compare: ${label}`}>
          <ListTree className="text-fg-subtle" />
          <span className="truncate">{label}</span>
          <ChevronDown className="text-fg-subtle" />
        </Button>
      }
    >
      <div
        ref={listRef}
        role="listbox"
        aria-label="What to compare"
        tabIndex={0}
        onKeyDown={onKey}
        aria-activedescendant={`scope-opt-${active}`}
        className="flex flex-col gap-px focus-visible:outline-none"
      >
        {options.map((o, i) => {
          if ("heading" in o)
            return (
              <div key={`h${i}`} className="px-2 pb-0.5 pt-2 text-2xs font-medium uppercase tracking-wide text-fg-subtle">
                {o.heading}
              </div>
            );
          idx++;
          const my = idx;
          const selected = sameScope(o.scope, scope);
          return (
            <div
              key={`o${i}`}
              id={`scope-opt-${my}`}
              data-index={my}
              role="option"
              aria-selected={selected}
              aria-disabled={!!o.disabledReason}
              title={o.disabledReason}
              onMouseEnter={() => setActive(my)}
              onClick={() => pick(o)}
              className={cn(
                "flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 [&_svg]:size-3.5",
                my === active && !o.disabledReason && "bg-hover",
                selected && "text-accent-text",
                o.disabledReason && "opacity-50",
              )}
            >
              <span className="mt-0.5 flex w-4 shrink-0 justify-center text-fg-muted">{o.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{o.title}</span>
                {o.disabledReason ? (
                  <span className="block text-xs text-fg-subtle">{o.disabledReason}</span>
                ) : o.detail ? (
                  <span className="block text-xs text-fg-subtle">{o.detail}</span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </Popover>
  );
}
