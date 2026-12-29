import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, EyeOff, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { extractError } from "@/components/files/helpers";
import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { SearchField } from "@/components/shared/Field";
import { PageHeader } from "@/components/shared/PageHeader";
import { ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { itemsApi, type StoreItem } from "./api";
import { itemIcon } from "./registry";
import { fmtAgo } from "./ui/format";
import { Sheet } from "./ui/Sheet";
import "./ui/items.css";

/**
 * ``/files/store`` — the Item Store. Everything is free and nothing is on
 * by default: "Get" adds an item to your New menus; opening it makes your
 * first file. Admins can hide an item from everyone.
 */
export function StorePage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isLoading } = useQuery({ queryKey: ["item-store"], queryFn: itemsApi.store });
  const { data: mine } = useQuery({ queryKey: ["item-files"], queryFn: () => itemsApi.list() });
  const [category, setCategory] = useState<string>("All");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<StoreItem | null>(null);
  const [creating, setCreating] = useState<string | null>(null);

  const items = data?.items ?? [];
  const categories = useMemo(() => ["All", ...Array.from(new Set(items.map((i) => i.category)))], [items]);
  const shown = items.filter(
    (i) =>
      (category === "All" || i.category === category) &&
      (!q.trim() || `${i.name} ${i.tagline} ${i.replaces}`.toLowerCase().includes(q.trim().toLowerCase())),
  );
  const byKind = useMemo(() => Object.fromEntries(items.map((i) => [i.kind, i])), [items]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["item-store"] });
    void qc.invalidateQueries({ queryKey: ["item-files"] });
    void qc.invalidateQueries({ queryKey: ["installed-items"] });
  };

  const add = useMutation({
    mutationFn: (kind: string) => itemsApi.add(kind),
    onSuccess: refresh,
    onError: (e) => toast.error(extractError(e)),
  });
  const remove = useMutation({
    mutationFn: (kind: string) => itemsApi.remove(kind),
    onSuccess: refresh,
    onError: (e) => toast.error(extractError(e)),
  });
  const hide = useMutation({
    mutationFn: (disabled: string[]) => itemsApi.setDisabled(disabled),
    onSuccess: refresh,
    onError: (e) => toast.error(extractError(e)),
  });

  const start = async (it: StoreItem) => {
    setCreating(it.kind);
    try {
      if (!it.installed) await itemsApi.add(it.kind);
      // One app = one file: open it (made the first time).
      const { file_id } = await itemsApi.openApp(it.kind);
      refresh();
      navigate(`/apps/${it.kind}/${file_id}`);
    } catch (e) {
      toast.error(extractError(e));
    } finally {
      setCreating(null);
    }
  };

  const disabledKinds = items.filter((i) => i.disabled).map((i) => i.kind);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Get apps" onBack={() => navigate("/apps")} backLabel="Your apps" middle={<SearchField value={q} onChange={setQ} label="Find an app" className="w-full max-w-sm" />} />
      <div className="promptly-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pb-10 pt-3 md:px-8">
      {!!mine?.length && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-[var(--text)]">Your apps</h2>
          <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1 md:mx-0 md:grid md:grid-cols-4 md:px-0">
            {mine.slice(0, 8).map((f) => {
              const it = byKind[f.kind];
              const Icon = itemIcon(it?.icon);
              return (
                <button
                  key={f.file_id}
                  type="button"
                  onClick={() => navigate(`/files/item/${f.file_id}`)}
                  className="flex min-w-[200px] items-center gap-3 ui-card p-3 text-left transition-colors hover:bg-[var(--hover)]"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: it?.color ?? "var(--accent)" }}>
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-[var(--text)]">{f.title}</span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">
                      {it?.name ?? f.kind}, {fmtAgo(f.updated_at)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0">
        {categories.map((c) => (
          <Chip key={c} active={c === category} onClick={() => setCategory(c)} className="shrink-0">
            {c}
          </Chip>
        ))}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16 text-[var(--text-muted)]">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : shown.length === 0 ? (
        <p className="py-16 text-center text-sm text-[var(--text-muted)]">
          {items.length ? "Nothing matches." : "No apps are available on this server yet."}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((it) => {
            const Icon = itemIcon(it.icon);
            return (
              <article
                key={it.kind}
                className={cn(
                  "ui-card flex flex-col gap-3 p-4",
                  it.disabled && "opacity-60",
                )}
              >
                <button type="button" onClick={() => setOpen(it)} className="flex items-start gap-3 text-left">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-white shadow-[var(--shadow-sm)]" style={{ background: it.color }}>
                    <Icon className="h-6 w-6" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[15px] font-semibold text-[var(--text)]">
                      {it.name}
                      {it.disabled && <EyeOff className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-label="Hidden from everyone" />}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-sm text-[var(--text-muted)]">{it.tagline}</span>
                  </span>
                </button>
                <div className="mt-auto flex items-center justify-between gap-2">
                  <span className="truncate text-xs text-[var(--text-muted)]">
                    {it.installed ? "You have it" : it.category}
                  </span>
                  {it.installed ? (
                    <Button size="sm" variant="secondary" onClick={() => void start(it)} loading={creating === it.kind} aria-label={`Open ${it.name}`}>
                      Open
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => add.mutate(it.kind)} disabled={add.isPending || it.disabled} aria-label={`Get ${it.name}`}>
                      Get
                    </Button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Sheet open={!!open} onClose={() => setOpen(null)} title={open?.name} size="md">
        {open && (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              {(() => {
                const Icon = itemIcon(open.icon);
                return (
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-white" style={{ background: open.color }}>
                    <Icon className="h-7 w-7" />
                  </span>
                );
              })()}
              <div className="min-w-0">
                <p className="text-sm text-[var(--text)]">{open.tagline}</p>
                {open.replaces && <p className="text-xs text-[var(--text-muted)]">{open.replaces}</p>}
              </div>
            </div>
            <p className="whitespace-pre-line text-sm leading-relaxed text-[var(--text)]">{open.description}</p>
            {!!open.highlights.length && (
              <ul className="flex flex-col gap-1.5">
                {open.highlights.map((h) => (
                  <li key={h} className="flex items-start gap-2 text-sm text-[var(--text)]">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    {h}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2 pt-2">
              <Button variant="primary" className="flex-1" onClick={() => void start(open)} loading={creating === open.kind} disabled={open.disabled}>
                {open.installed ? `Open ${open.name}` : `Get ${open.name}`}
              </Button>
              {open.installed && (
                <Button
                  onClick={() => {
                    remove.mutate(open.kind);
                    setOpen(null);
                    toast.info(`${open.name} is no longer in your apps. What you made with it stays in Files, under Apps.`);
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
            {data?.is_admin && (
              <ToggleRow
                title="Hide from everyone"
                detail="Nobody can get it. What people made with it can still be read."
                checked={open.disabled}
                onChange={(on) => {
                  hide.mutate(on ? [...disabledKinds, open.kind] : disabledKinds.filter((k) => k !== open.kind));
                  setOpen({ ...open, disabled: on });
                }}
              />
            )}
          </div>
        )}
      </Sheet>
        </div>
      </div>
    </div>
  );
}
