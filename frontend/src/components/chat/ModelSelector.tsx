import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Eye } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/shared/Button";
import { SearchField } from "@/components/shared/Field";
import { Popover } from "@/components/shared/Popover";
import { useChatModels } from "@/hooks/useProviders";
import { useAuthStore } from "@/store/authStore";
import { useModelStore, useSelectedModel } from "@/store/modelStore";
import { cn } from "@/utils/cn";

interface ModelSelectorProps {
  /** On a phone's page top: a shorter name. */
  compact?: boolean;
  /** It always floats now; still said by a page or two. */
  floating?: boolean;
}

export function ModelSelector({ compact = false }: ModelSelectorProps) {
  const { isLoading } = useChatModels();
  const available = useModelStore((s) => s.available);
  const selected = useSelectedModel();
  const setSelection = useModelStore((s) => s.setSelection);
  const pickerOpenNonce = useModelStore((s) => s.pickerOpenNonce);
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const ref = useRef<HTMLDivElement | null>(null);
  const navigate = useNavigate();
  const isAdmin = useAuthStore((s) => s.user?.role === "admin");
  // An admin can lock a member to one model: no dropdown, just its name.
  const locked = useAuthStore((s) => s.user?.role !== "admin" && !!s.user?.model_locked);

  // Open on demand when another surface requests it (e.g. the
  // "Pick another model" action on a stream-error card). Skips the
  // initial mount value so we don't pop open on first render.
  const lastNonceRef = useRef(pickerOpenNonce);
  useEffect(() => {
    if (pickerOpenNonce === lastNonceRef.current) return;
    lastNonceRef.current = pickerOpenNonce;
    setOpen(true);
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [pickerOpenNonce]);

  // Group models for the dropdown. Custom models render as a single
  // top "Internal" section (they share no real provider) so they're easy
  // to pluck out of OpenRouter's 100+ rows. Raw provider groups follow in
  // their natural list order.
  const grouped = useMemo(() => {
    // Image-output models (e.g. gemini-*-image) aren't conversational —
    // they're plumbing for the `generate_image` tool, which the admin
    // configures under Models → Defaults. Hide them from the chat
    // picker so users can't select one as their chat model.
    const selectable = available.filter((m) => !m.supports_image_output);
    const customs = selectable.filter((m) => m.is_custom);
    const raws = selectable.filter((m) => !m.is_custom);

    const byProvider = new Map<
      string,
      { name: string; models: typeof available }
    >();
    for (const m of raws) {
      const existing = byProvider.get(m.provider_id);
      if (existing) existing.models.push(m);
      else byProvider.set(m.provider_id, { name: m.provider_name, models: [m] });
    }

    const groups: Array<{
      key: string;
      name: string;
      models: typeof available;
      isCustom?: boolean;
    }> = [];
    if (customs.length > 0) {
      groups.push({
        key: "__custom__",
        name: "Internal",
        models: customs,
        isCustom: true,
      });
    }
    for (const [providerId, g] of byProvider.entries()) {
      groups.push({ key: providerId, name: g.name, models: g.models });
    }
    return groups;
  }, [available]);

  if (isLoading) return <span className="ui-small">Loading the models…</span>;

  if (available.length === 0) {
    // Only an admin can add one: for anyone else a button would lead nowhere.
    if (!isAdmin) return <span className="ui-small" title="Ask whoever looks after this Promptly">No AI yet</span>;
    return (
      <Button size="sm" onClick={() => navigate("/settings/server/models")}>
        Set up the AI
      </Button>
    );
  }

  // The model's own name; the provider it runs on means nothing to most
  // people, so it's only in the tooltip. A custom model never shows its provider.
  const label = selected ? selected.display_name : "Choose a model";
  const fullLabel = selected && !selected.is_custom ? `${selected.display_name}, ${selected.note ?? selected.provider_name}` : label;

  if (locked) return compact ? null : <span className="ui-small max-w-[220px] truncate" title={fullLabel}>{label}</span>;

  const many = grouped.reduce((n, g) => n + g.models.length, 0) > 9;
  const wanted = find.trim().toLowerCase();
  const groups = grouped.map((g) => ({ ...g, models: wanted ? g.models.filter((m) => `${m.display_name} ${m.model_id}`.toLowerCase().includes(wanted)) : g.models })).filter((g) => g.models.length);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=option]"));
    const at = all.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    all[(at + (e.key === "ArrowDown" ? 1 : at < 0 ? 0 : -1) + all.length) % all.length]?.focus();
  };

  return (
    <div ref={ref} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={compact ? (selected ? `Model: ${label}. Tap to change.` : "Choose a model") : undefined}
        title={fullLabel}
        data-variant="ghost"
        data-size="sm"
        className={cn("ui-btn ui-reach", compact && "!px-2")}
      >
        <span className={cn("truncate", compact ? "max-w-[7.5rem]" : "max-w-[220px]")}>{label}</span>
        <ChevronDown aria-hidden className={cn("h-3.5 w-3.5 flex-none text-[var(--text-muted)] transition-transform duration-[var(--motion-base)]", open && "rotate-180")} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref.current} placement="bottom-end" className="ui-menu w-80 !max-w-[calc(100vw-16px)]">
        <div onKeyDown={onKeyDown}>
          {many && (
            <div className="sticky top-0 z-10 bg-[var(--over)] p-1">
              <SearchField label="Find a model" value={find} onChange={setFind} />
            </div>
          )}
          <div role="listbox" aria-label="Models">
            {groups.map((group) => (
              <div key={group.key} role="group" aria-label={group.name}>
                {groups.length > 1 && <p className="ui-small px-2.5 pb-1 pt-2 font-medium">{group.name}</p>}
                {group.models.map((m) => {
                  const active = selected?.provider_id === m.provider_id && selected?.model_id === m.model_id;
                  const second = m.needs_setup ? (isAdmin ? "Not ready: choose the model behind it" : "Not ready: an admin needs to choose its model") : m.is_custom ? "" : (m.note ?? "");
                  return (
                    <button
                      key={`${m.provider_id}:${m.model_id}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      title={m.is_custom ? undefined : m.model_id}
                      data-needs-setup={m.needs_setup ? "true" : undefined}
                      onClick={() => {
                        setOpen(false);
                        // Not ready: an admin goes straight to choosing its
                        // model; for anyone else it stays selectable, and a
                        // message to it explains itself.
                        if (m.needs_setup && isAdmin) return navigate("/setup?step=models");
                        setSelection(m.provider_id, m.model_id);
                      }}
                      className="ui-menu-row"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{m.display_name}</span>
                        {second && <span className={cn("ui-small block truncate", m.needs_setup && "!text-[var(--warning-ink)]")}>{second}</span>}
                      </span>
                      {m.supports_vision && (
                        <span title="It can look at pictures" className="flex-none text-[var(--text-subtle)]">
                          <Eye aria-hidden className="h-4 w-4" />
                          <span className="sr-only">It can look at pictures</span>
                        </span>
                      )}
                      <Check aria-hidden className={cn("h-4 w-4 flex-none", !active && "invisible")} />
                    </button>
                  );
                })}
              </div>
            ))}
            {!groups.length && <p className="ui-small px-2.5 py-3">No model by that name.</p>}
          </div>
        </div>
      </Popover>
    </div>
  );
}
