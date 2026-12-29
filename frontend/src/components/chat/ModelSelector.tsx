import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Eye } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Popover } from "@/components/shared/Popover";
import { useChatModels } from "@/hooks/useProviders";
import { useAuthStore } from "@/store/authStore";
import { useModelStore, useSelectedModel } from "@/store/modelStore";
import { cn } from "@/utils/cn";

interface ModelSelectorProps {
  /** Compact rendering for tight headers (mobile). Collapses the trigger
   *  to an icon-only button — no model name, no provider — so it stops
   *  shoving the hamburger into the Share button on small screens. The
   *  dropdown opens at the same right-anchored position and is identical
   *  to the desktop list, so power users still get full control. */
  compact?: boolean;
  /** Sitting at the bottom of the screen: open above the button, not off the edge. */
  upward?: boolean;
  /** Inside a sheet or dialog: the list floats over it, so the sheet needs
   *  no empty space for it to open into. */
  floating?: boolean;
}

export function ModelSelector({ compact = false, upward = false, floating = false }: ModelSelectorProps) {
  const { isLoading } = useChatModels();
  const available = useModelStore((s) => s.available);
  const selected = useSelectedModel();
  const setSelection = useModelStore((s) => s.setSelection);
  const pickerOpenNonce = useModelStore((s) => s.pickerOpenNonce);
  const [open, setOpen] = useState(false);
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

  useEffect(() => {
    if (!open || floating) return; // floating: the popover closes itself
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open, floating]);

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

  if (isLoading) {
    return (
      <div className="text-xs text-[var(--text-muted)]">Loading models...</div>
    );
  }

  if (available.length === 0) {
    if (compact) {
      // Non-admins can't add one — /models bounced them back to /chat.
      if (!isAdmin) {
        return (
          <span
            title="No model available — ask an admin to add one"
            aria-label="No model available"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--border)] text-[var(--text-muted)]"
          >
            <ChevronDown className="h-4 w-4" />
          </span>
        );
      }
      return (
        <button
          onClick={() => navigate("/settings/server/models")}
          aria-label="Configure a model"
          title="Configure a model"
          className={cn(
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md",
            "border border-dashed border-[var(--border)] text-[var(--text-muted)]",
            "hover:text-[var(--text)]"
          )}
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      );
    }
    // Only an admin can actually add a provider. Offering the button to
    // everyone meant a non-admin clicked "Configure a model" and got
    // silently redirected back to /chat (the ``/models`` route bounces
    // non-admins), which read as the app being broken.
    if (!isAdmin) {
      return (
        <span className="inline-flex items-center rounded-input border border-dashed border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)]">
          No model available
        </span>
      );
    }
    return (
      <button
        onClick={() => navigate("/settings/server/models")}
        className="inline-flex items-center gap-1.5 rounded-input border border-dashed border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
      >
        Configure a model
        <ChevronDown className="h-3 w-3" />
      </button>
    );
  }

  // The model's own name; the provider it runs on ("· OpenRouter") means
  // nothing to most people, so it's only in the tooltip. A custom model
  // never shows its provider.
  const label = selected ? selected.display_name : "Select a model";
  const fullLabel = selected && !selected.is_custom ? `${selected.display_name} · ${selected.note ?? selected.provider_name}` : label;

  if (locked) {
    if (compact) return null;
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-input border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text)]"
        title={fullLabel}
      >
        <span className="max-w-[220px] truncate">{label}</span>
        {selected?.supports_vision && <VisionBadge compact />}
      </span>
    );
  }

  const list = grouped.map((group) => (
    <div key={group.key} className="py-1">
      <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {group.name}
      </div>
      {group.models.map((m) => {
        const active =
          selected?.provider_id === m.provider_id &&
          selected?.model_id === m.model_id;
        const subtitle = m.needs_setup
          ? isAdmin
            ? "Not ready: choose the model behind it"
            : "Not ready: an admin needs to choose its model"
          : m.is_custom
          ? `Internal model${m.context_window ? ` · ${(m.context_window / 1000).toFixed(0)}k ctx` : ""}`
          : m.note
          ? m.note
          : `${m.model_id}${m.context_window ? ` · ${(m.context_window / 1000).toFixed(0)}k ctx` : ""}`;
        return (
          <button
            key={`${m.provider_id}:${m.model_id}`}
            role="option"
            aria-selected={active}
            data-needs-setup={m.needs_setup ? "true" : undefined}
            onClick={() => {
              setOpen(false);
              // Not ready: an admin goes straight to choosing its
              // model; for anyone else it stays selectable, and a
              // message to it explains itself.
              if (m.needs_setup && isAdmin) {
                navigate("/setup?step=models");
                return;
              }
              setSelection(m.provider_id, m.model_id);
            }}
            className={cn(
              "flex w-full items-start gap-2 px-3 py-2 text-left text-sm transition",
              "hover:bg-[var(--hover)]",
              active && "bg-[color-mix(in_srgb,var(--text)_7%,transparent)]"
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-medium">
                  {m.display_name}
                </span>
                {m.supports_vision && <VisionBadge />}
              </div>
              <div
                className={cn(
                  "truncate text-[11px]",
                  m.needs_setup ? "text-amber-700 dark:text-amber-400" : "text-[var(--text-muted)]"
                )}
              >
                {subtitle}
              </div>
            </div>
            {active && (
              <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
            )}
          </button>
        );
      })}
    </div>
  ));

  return (
    <div ref={ref} className="relative">
      {compact ? (
        <button
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={selected ? `Model: ${label}. Tap to change.` : "Select a model"}
          title={fullLabel}
          className={cn(
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md",
            "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]",
            "hover:bg-[var(--hover)]"
          )}
        >
          {/* Tiny vision dot in the top-right corner so power users
              still know at a glance whether the active model can see
              images. Hidden when the model isn't vision-capable. */}
          {selected?.supports_vision && (
            <span
              aria-hidden
              className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-violet-500"
            />
          )}
          <ChevronDown
            className={cn("h-4 w-4 transition-transform", open && "rotate-180")}
          />
        </button>
      ) : (
        <button
          onClick={() => setOpen((v) => !v)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-input border px-3 py-1.5 text-xs",
            "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]",
            "hover:bg-[var(--hover)]"
          )}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          <span className="max-w-[220px] truncate">{label}</span>
          {selected?.supports_vision && <VisionBadge compact />}
          <ChevronDown
            className={cn("h-3 w-3 transition-transform", open && "rotate-180")}
          />
        </button>
      )}

      {floating && (
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          anchor={ref.current}
          placement="bottom-end"
          role="listbox"
          aria-label="Models"
          className="promptly-scroll max-h-[min(24rem,calc(100dvh-16px))] w-[min(20rem,calc(100vw-1.5rem))]"
        >
          {list}
        </Popover>
      )}
      {open && !floating && (
        <div
          role="listbox"
          className={cn(
            "promptly-scroll absolute right-0 z-20 max-h-96 overflow-y-auto rounded-card border shadow-lg",
            upward ? "bottom-full mb-1" : "mt-1",
            "border-[var(--border)] bg-[var(--surface)]",
            // Wider on desktop, but cap to viewport width on mobile so
            // the dropdown never scrolls horizontally off-screen.
            "w-[min(20rem,calc(100vw-1.5rem))]"
          )}
        >
          {list}
        </div>
      )}
    </div>
  );
}

function VisionBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-full font-medium uppercase tracking-wide",
        "bg-violet-500/15 text-violet-600 dark:text-violet-300",
        compact ? "px-1.5 py-px text-[9px]" : "px-1.5 py-0.5 text-[9px]"
      )}
      title="This model can read images you attach"
    >
      <Eye className="h-2.5 w-2.5" />
      Vision
    </span>
  );
}
