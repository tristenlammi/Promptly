import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Brain,
  Check,
  ChevronDown,
  ClipboardPaste,
  Download,
  Eraser,
  ExternalLink,
  Loader2,
  Pencil,
  Pin,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { authApi } from "@/api/auth";
import {
  memoryApi,
  type Memory,
  type MemoryConsolidateResult,
  type MemoryEditOp,
  type MemoryImportResult,
  MEMORY_CATEGORIES,
} from "@/api/memory";
import { useToastStore, toast } from "@/store/toastStore";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Modal } from "@/components/shared/Modal";
import { formatRelativeTime } from "@/components/files/helpers";
import { useAuthStore } from "@/store/authStore";
import { apiErrorMessage } from "@/utils/apiError";
import { FactHistory, FactPeople, MemoryExtras } from "./MemoryExtras";
import { cn } from "@/utils/cn";

type MemoryMode = "off" | "auto" | "manual";

const MODE_OPTIONS: { value: MemoryMode; label: string; title: string }[] = [
  { value: "off", label: "Off", title: "Don't capture or use any memories" },
  {
    value: "auto",
    label: "Auto",
    title: "Capture durable facts automatically and use them everywhere",
  },
  {
    value: "manual",
    label: "Self-managed",
    title: "Only you add memories — Promptly never captures on its own",
  },
];

type SortMode = "recent" | "pinned" | "category";

const CATEGORY_LABELS: Record<string, string> = {
  identity: "Identity",
  preferences: "Preferences",
  projects: "Projects",
  context: "Context",
};

const CATEGORY_ORDER = ["identity", "preferences", "projects", "context"];

/** A fact looks stale when it hasn't been applied to any chat in ~3 months
 *  (or was never used and is past that age). Purely advisory — the badge
 *  nudges a review, nothing is auto-deleted. */
const STALE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

function isStale(m: Memory): boolean {
  const lastActivity = m.last_used_at ?? m.created_at;
  if (!lastActivity) return false;
  return Date.now() - new Date(lastActivity).getTime() > STALE_AFTER_MS;
}

/** Sort + group memories by the chosen mode. */
/** Matches MAX_MEMORIES on the server (memory/constants.py). */
const MEMORY_LIMIT = 200;

function groupMemories(
  memories: Memory[],
  sortMode: SortMode
): { label: string | null; items: Memory[] }[] {
  if (sortMode === "pinned") {
    const pinned = memories.filter((m) => m.pinned);
    const rest = memories.filter((m) => !m.pinned);
    const groups: { label: string | null; items: Memory[] }[] = [];
    if (pinned.length) groups.push({ label: "Pinned", items: pinned });
    if (rest.length) groups.push({ label: null, items: rest });
    return groups;
  }
  if (sortMode === "category") {
    const byCategory = new Map<string, Memory[]>();
    for (const m of memories) {
      const key = m.category && CATEGORY_LABELS[m.category] ? m.category : "__other__";
      if (!byCategory.has(key)) byCategory.set(key, []);
      byCategory.get(key)!.push(m);
    }
    const ordered = [
      ...CATEGORY_ORDER.filter((c) => byCategory.has(c)),
      ...(byCategory.has("__other__") ? ["__other__"] : []),
    ];
    return ordered.map((key) => ({
      label: key === "__other__" ? "Other" : CATEGORY_LABELS[key],
      items: byCategory.get(key)!,
    }));
  }
  // recent — flat, no grouping label
  return [{ label: null, items: [...memories].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  )}];
}

/** Cross-chat memory management (Phase 6 + Phase 2 overhaul).
 *
 * Lets the user see, edit, and delete the durable facts the assistant
 * has remembered about them across conversations, add their own, and
 * toggle the whole feature off. Memories are grouped by category, can be
 * pinned so they always inject, and include provenance (source + timestamp).
 */
export function MemoryPanel() {
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const patchSettings = useAuthStore((s) => s.patchSettings);
  const setUser = useAuthStore((s) => s.setUser);
  const pushToast = useToastStore((s) => s.push);
  const importFileRef = useRef<HTMLInputElement>(null);

  const mode: MemoryMode =
    user?.settings?.memory_mode ??
    (user?.settings?.memory_enabled === false ? "off" : "auto");
  const enabled = mode !== "off";

  const [toggleBusy, setToggleBusy] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);

  // Add-new form
  const [draft, setDraft] = useState("");
  const [draftCategory, setDraftCategory] = useState<string>("");
  const [draftPinned, setDraftPinned] = useState(false);

  // Inline-edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editCategory, setEditCategory] = useState<string>("");

  // List controls
  const [filter, setFilter] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("recent");
  const [sortOpen, setSortOpen] = useState(false);

  // Bulk select
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);

  const { data: memories = [], isLoading } = useQuery({
    queryKey: ["memories"],
    queryFn: memoryApi.list,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["memories"] });

  const createMut = useMutation({
    mutationFn: () =>
      memoryApi.create(draft.trim(), {
        category: draftCategory || null,
        pinned: draftPinned,
      }),
    onSuccess: () => {
      setDraft("");
      setDraftCategory("");
      setDraftPinned(false);
      setActionError(null);
      void invalidate();
    },
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof memoryApi.update>[1] }) =>
      memoryApi.update(id, patch),
    onSuccess: () => {
      setEditingId(null);
      setEditText("");
      setEditCategory("");
      setActionError(null);
      void invalidate();
    },
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => memoryApi.remove(id),
    onSuccess: () => void invalidate(),
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const clearMut = useMutation({
    mutationFn: () => memoryApi.clear(),
    onSuccess: () => void invalidate(),
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const bulkDeleteMut = useMutation({
    mutationFn: (ids: string[]) => memoryApi.bulkRemove(ids),
    onSuccess: () => {
      setSelected(new Set());
      setSelectMode(false);
      void invalidate();
    },
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const pinMut = useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      memoryApi.update(id, { pinned }),
    onSuccess: () => void invalidate(),
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  // Plain-English editing. Deliberately propose-then-approve: an
  // instruction like "forget the work stuff" is genuinely ambiguous about
  // scope, and this is the one place a user bulk-edits durable state.
  const [instruction, setInstruction] = useState("");
  const [plan, setPlan] = useState<MemoryEditOp[] | null>(null);

  const instructMut = useMutation({
    mutationFn: (text: string) => memoryApi.instruct(text),
    onSuccess: (changes) => setPlan(changes),
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const applyMut = useMutation({
    mutationFn: (ops: MemoryEditOp[]) => memoryApi.applyInstruction(ops),
    onSuccess: (result) => {
      void invalidate();
      setPlan(null);
      setInstruction("");
      const parts = [
        result.added ? `${result.added} added` : "",
        result.updated ? `${result.updated} updated` : "",
        result.deleted ? `${result.deleted} removed` : "",
      ].filter(Boolean);
      pushToast({
        message: parts.length
          ? `Memory updated: ${parts.join(", ")}.`
          : "Nothing changed.",
        type: "success",
      });
    },
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  const consolidateMut = useMutation({
    mutationFn: () => memoryApi.consolidate(),
    onSuccess: (result: MemoryConsolidateResult) => {
      void invalidate();
      pushToast({
        message: result.merged_groups
          ? `Tidied up: merged ${result.merged_groups} ${
              result.merged_groups === 1 ? "group" : "groups"
            } of overlapping facts (${result.removed} removed).`
          : "Nothing to tidy — no overlapping facts found.",
        type: "success",
      });
    },
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  // A Promptly export (JSON array) or plain text, one fact per line —
  // pasted, or read from a .txt / .md file (R-329).
  const importMut = useMutation({
    mutationFn: (input: { items: unknown[] } | { text: string }) =>
      "text" in input ? memoryApi.importText(input.text) : memoryApi.import(input.items),
    onSuccess: (result: MemoryImportResult) => {
      void invalidate();
      setPasteOpen(false);
      setPasteText("");
      const parts = [
        `Imported ${result.imported} ${result.imported === 1 ? "memory" : "memories"}`,
      ];
      if (result.updated) parts.push(`${result.updated} updated`);
      if (result.skipped) parts.push(`${result.skipped} skipped`);
      if (result.errors)
        parts.push(`${result.errors} ${result.errors === 1 ? "error" : "errors"}`);
      pushToast({
        message: parts.join(" · "),
        type: result.errors > 0 ? "warning" : "success",
      });
    },
    onError: (err) =>
      setActionError(apiErrorMessage(err)),
  });

  // "Paste facts" dialog.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    let text: string;
    try {
      text = await file.text();
    } catch {
      setActionError("Couldn't read that file.");
      return;
    }
    if (!/\.json$/i.test(file.name) && file.type !== "application/json") {
      // .txt / .md — one fact per line; bullets are stripped server-side.
      if (!text.trim()) {
        setActionError("That file is empty.");
        return;
      }
      importMut.mutate({ text });
      return;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      const items = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" &&
            Array.isArray((parsed as { memories?: unknown }).memories)
          ? ((parsed as { memories: unknown[] }).memories)
          : null;
      if (!items) {
        setActionError("Import file must be a JSON array.");
        return;
      }
      importMut.mutate({ items });
    } catch {
      setActionError("Could not parse the import file. Make sure it's a valid Promptly memory export.");
    }
  };

  const setMode = async (next: MemoryMode) => {
    if (next === mode) return;
    setToggleError(null);
    setToggleBusy(true);
    const patch = { memory_mode: next, memory_enabled: next !== "off" };
    patchSettings(patch);
    try {
      const fresh = await authApi.updatePreferences(patch);
      setUser(fresh);
    } catch (err) {
      patchSettings({ memory_mode: mode, memory_enabled: mode !== "off" });
      setToggleError(err instanceof Error ? err.message : String(err));
    } finally {
      setToggleBusy(false);
    }
  };

  const askSensitive = user?.settings?.memory_sensitive === "ask";
  const setAskSensitive = async (ask: boolean) => {
    setToggleError(null);
    const next = ask ? ("ask" as const) : ("save" as const);
    patchSettings({ memory_sensitive: next });
    try {
      setUser(await authApi.updatePreferences({ memory_sensitive: next }));
    } catch (err) {
      patchSettings({ memory_sensitive: askSensitive ? "ask" : "save" });
      setToggleError(err instanceof Error ? err.message : String(err));
    }
  };

  const startEdit = (m: Memory) => {
    setEditingId(m.id);
    setEditText(m.content);
    setEditCategory(m.category ?? "");
    setActionError(null);
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filterText = filter.trim().toLowerCase();
  const filtered = filterText
    ? memories.filter((m) => m.content.toLowerCase().includes(filterText))
    : memories;

  const groups = groupMemories(filtered, sortMode);

  const SORT_LABELS: Record<SortMode, string> = {
    recent: "Recent",
    pinned: "Pinned first",
    category: "Category",
  };

  return (
    <section className="overflow-hidden rounded-card border border-[var(--border)] bg-[var(--surface)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="text-[var(--text-muted)]">
            <Brain className="h-4 w-4" />
          </span>
          <h3 className="text-sm font-semibold">Memory</h3>
        </div>
        <ModeSelector
          value={mode}
          onChange={(v) => void setMode(v)}
          disabled={toggleBusy}
        />
      </header>

      <div className="space-y-4 px-4 py-4">
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
          {mode === "off"
            ? "Memory is off. Promptly won't capture new facts or use saved ones — nothing is deleted, so you can turn it back on anytime."
            : mode === "manual"
              ? "Self-managed: Promptly uses the facts you add below across all your chats, but never captures anything on its own. You have full control over what it remembers about you."
              : "Automatic: Promptly remembers durable facts you share (your name, role, tools, how you like answers) and applies them across all your chats. Say “remember that…” to save one on purpose, or add your own below."}
        </p>

        {mode === "auto" && (
          <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-[var(--text-muted)]">
            <input
              type="checkbox"
              checked={askSensitive}
              onChange={(e) => void setAskSensitive(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>
              Ask me before saving health, money and other sensitive details.
              Left off, they're saved like anything else.
            </span>
          </label>
        )}

        {toggleError && (
          <ErrorBox
            message={`Couldn't update setting: ${toggleError}`}
            onDismiss={() => setToggleError(null)}
          />
        )}

        {/* Everything stored stays visible — and deletable, exportable — even
            with memory off (R-291). Only adding, editing in words and Tidy up
            need it on. */}
        {(
          <>
            {/* ── Add new ───────────────────────────────────────────────── */}
            {enabled && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (draft.trim()) createMut.mutate();
              }}
            >
              <div className="flex items-start gap-2">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Add something for Promptly to remember…"
                  rows={1}
                  maxLength={600}
                  className={cn(
                    "min-h-[38px] flex-1 resize-y rounded-input border border-[var(--border)]",
                    "bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)]",
                    "placeholder:text-[var(--text-muted)] focus:border-[var(--highlight)] focus:outline-none"
                  )}
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!draft.trim() || createMut.isPending}
                  className="mt-0.5 shrink-0"
                >
                  {createMut.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  Add
                </Button>
              </div>
              {/* Category + pin for new fact */}
              <div className="flex items-center gap-3">
                <select
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value)}
                  className={cn(
                    "h-7 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2 text-xs",
                    "text-[var(--text)] focus:border-[var(--highlight)] focus:outline-none"
                  )}
                >
                  <option value="">No category</option>
                  {MEMORY_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-muted)]">
                  <input
                    type="checkbox"
                    checked={draftPinned}
                    onChange={(e) => setDraftPinned(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <Pin className="h-3 w-3" />
                  Always inject
                </label>
              </div>
            </form>
            )}

            {actionError && (
              <ErrorBox
                message={actionError}
                onDismiss={() => setActionError(null)}
              />
            )}

            <MemoryExtras />

            {/* ── Memory list ───────────────────────────────────────────── */}
            {isLoading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading memories…
              </div>
            ) : memories.length === 0 ? (
              <p className="py-2 text-xs text-[var(--text-muted)]">
                {mode === "manual"
                  ? "Nothing saved yet. Add a fact above and Promptly will use it everywhere."
                  : "Nothing saved yet. Memories appear here as you chat."}
              </p>
            ) : (
              <div className="space-y-2">
                {/* Toolbar */}
                {selectMode && selected.size > 0 ? (
                  <div className="flex items-center justify-between gap-2 rounded-input border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5">
                    <span className="text-xs font-medium text-[var(--text)]">
                      {selected.size} selected
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelected(new Set());
                          setSelectMode(false);
                        }}
                        className="text-[var(--text-muted)]"
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={bulkDeleteMut.isPending}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `Delete ${selected.size} ${selected.size === 1 ? "memory" : "memories"}?`,
                            message: "This can't be undone.",
                            confirmLabel: "Delete",
                            danger: true,
                          });
                          if (ok) bulkDeleteMut.mutate([...selected]);
                        }}
                        className="text-[var(--danger)] hover:bg-[var(--danger-bg)]"
                      >
                        {bulkDeleteMut.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        Delete
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                        {memories.length} / {MEMORY_LIMIT}{" "}
                        {memories.length === 1 ? "memory" : "memories"}
                        {memories.length >= MEMORY_LIMIT * 0.9 && (
                          <span
                            className="ml-1.5 normal-case tracking-normal text-[var(--warning)]"
                            title="When memory is full, the oldest unpinned facts Promptly picked up on its own make room for new ones. Facts you added or pinned are never removed."
                          >
                            · nearly full
                          </span>
                        )}
                      </span>
                      {/* Sort dropdown */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setSortOpen((o) => !o)}
                          className={cn(
                            "flex h-6 items-center gap-1 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2",
                            "text-[10px] text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]"
                          )}
                        >
                          {SORT_LABELS[sortMode]}
                          <ChevronDown className="h-3 w-3" />
                        </button>
                        {sortOpen && (
                          <div
                            className="absolute left-0 top-full z-20 mt-1 min-w-[130px] rounded-card border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg"
                            onMouseLeave={() => setSortOpen(false)}
                          >
                            {(["recent", "pinned", "category"] as SortMode[]).map(
                              (s) => (
                                <button
                                  key={s}
                                  type="button"
                                  onClick={() => {
                                    setSortMode(s);
                                    setSortOpen(false);
                                  }}
                                  className={cn(
                                    "flex w-full items-center gap-2 px-3 py-1.5 text-xs",
                                    "hover:bg-[var(--hover)]",
                                    s === sortMode
                                      ? "text-[var(--accent-text)]"
                                      : "text-[var(--text)]"
                                  )}
                                >
                                  {s === sortMode && <Check className="h-3 w-3" />}
                                  {SORT_LABELS[s]}
                                </button>
                              )
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {memories.length > 6 && (
                        <input
                          type="search"
                          value={filter}
                          onChange={(e) => setFilter(e.target.value)}
                          placeholder="Filter…"
                          className={cn(
                            "h-7 w-28 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs",
                            "text-[var(--text)] placeholder:text-[var(--text-muted)]",
                            "focus:border-[var(--highlight)] focus:outline-none"
                          )}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectMode((s) => !s);
                          setSelected(new Set());
                        }}
                        className={cn(
                          "h-7 rounded-input border px-2.5 text-xs",
                          selectMode
                            ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--accent-text)]"
                            : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]"
                        )}
                      >
                        Select
                      </button>
                    </div>
                  </div>
                )}

                {filtered.length === 0 ? (
                  <p className="py-2 text-xs text-[var(--text-muted)]">
                    No memories match "{filter.trim()}".
                  </p>
                ) : (
                  <div className="promptly-scroll max-h-[28rem] space-y-3 overflow-y-auto">
                    {groups.map((group, gi) => (
                      <div key={gi}>
                        {group.label && (
                          <div className="mb-1 flex items-center gap-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                              {group.label}
                            </span>
                            <div className="h-px flex-1 bg-[var(--border)]" />
                          </div>
                        )}
                        <ul className="divide-y divide-[var(--border)] rounded-input border border-[var(--border)]">
                          {group.items.map((m) => (
                            <MemoryRow
                              key={m.id}
                              memory={m}
                              editingId={editingId}
                              editText={editText}
                              editCategory={editCategory}
                              onEditTextChange={setEditText}
                              onEditCategoryChange={setEditCategory}
                              onStartEdit={startEdit}
                              onSaveEdit={() =>
                                updateMut.mutate({
                                  id: m.id,
                                  patch: {
                                    content: editText.trim(),
                                    category: editCategory || null,
                                  },
                                })
                              }
                              onCancelEdit={() => {
                                setEditingId(null);
                                setEditText("");
                                setEditCategory("");
                              }}
                              onDelete={() => deleteMut.mutate(m.id)}
                              onPin={() =>
                                pinMut.mutate({ id: m.id, pinned: !m.pinned })
                              }
                              updatePending={updateMut.isPending}
                              deletePending={deleteMut.isPending}
                              pinPending={pinMut.isPending}
                              selectMode={selectMode}
                              selected={selected.has(m.id)}
                              onToggleSelect={() => toggleSelect(m.id)}
                            />
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── Edit in your own words ───────────────────────────────── */}
            {enabled && memories.length > 0 && !selectMode && (
              <div className="rounded-card border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-[var(--text)]">
                  <Eraser className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                  Change memory in your own words
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={instruction}
                    onChange={(e) => {
                      setInstruction(e.target.value);
                      setPlan(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && instruction.trim()) {
                        e.preventDefault();
                        instructMut.mutate(instruction.trim());
                      }
                    }}
                    placeholder="e.g. forget everything about my old job at Acme"
                    className={cn(
                      "min-w-0 flex-1 rounded-input border px-2.5 py-1.5 text-xs",
                      "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]",
                      "outline-none focus:border-[var(--highlight)]"
                    )}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!instruction.trim() || instructMut.isPending}
                    onClick={() => instructMut.mutate(instruction.trim())}
                    className="border border-[var(--border)] text-[var(--text-muted)]"
                  >
                    {instructMut.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Preview
                  </Button>
                </div>

                {plan !== null && plan.length === 0 && (
                  <p className="mt-2 text-xs text-[var(--text-muted)]">
                    Nothing saved matches that — memory is unchanged.
                  </p>
                )}

                {plan !== null && plan.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <ul className="space-y-1.5 text-xs">
                      {plan.map((change, i) => (
                        <li
                          key={`${change.op}-${change.id ?? i}`}
                          className="leading-snug"
                        >
                          {change.op === "delete" && (
                            <span className="text-[var(--text-muted)]">
                              <span className="font-medium text-red-600 dark:text-red-400">
                                Remove
                              </span>{" "}
                              <span className="line-through">
                                {change.before}
                              </span>
                            </span>
                          )}
                          {change.op === "update" && (
                            <span className="text-[var(--text-muted)]">
                              <span className="font-medium text-[var(--accent-text)]">
                                Change
                              </span>{" "}
                              <span className="line-through">
                                {change.before}
                              </span>{" "}
                              → <span className="text-[var(--text)]">{change.after}</span>
                            </span>
                          )}
                          {change.op === "add" && (
                            <span className="text-[var(--text-muted)]">
                              <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                Add
                              </span>{" "}
                              <span className="text-[var(--text)]">{change.after}</span>
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        disabled={applyMut.isPending}
                        onClick={() => applyMut.mutate(plan)}
                      >
                        {applyMut.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        Apply {plan.length}{" "}
                        {plan.length === 1 ? "change" : "changes"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setPlan(null)}
                        className="text-[var(--text-muted)]"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── Footer: Export / Import / Forget ─────────────────────── */}
            {!selectMode && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* Tidy up + Export + Import + Paste */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {enabled && memories.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={consolidateMut.isPending}
                      title="One AI pass that merges overlapping or duplicate facts. Nothing is deleted except facts absorbed into a merge."
                      onClick={async () => {
                        const ok = await confirm({
                          title: "Tidy up memories?",
                          message:
                            "An AI pass will look over your saved facts and merge ones that say the same thing. Facts are only combined, never dropped or rewritten beyond the merge.",
                          confirmLabel: "Tidy up",
                        });
                        if (ok) consolidateMut.mutate();
                      }}
                      className="border border-[var(--border)] text-[var(--text-muted)]"
                    >
                      {consolidateMut.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      Tidy up
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      void memoryApi
                        .exportFile()
                        .catch(() => toast.error("Couldn't export your memories."));
                    }}
                    disabled={memories.length === 0}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs",
                      "border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]",
                      "hover:bg-[var(--hover)] hover:text-[var(--text)]",
                      memories.length === 0 && "pointer-events-none opacity-40"
                    )}
                    aria-disabled={memories.length === 0}
                  >
                    <Download className="h-3 w-3" />
                    Export
                  </button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={importMut.isPending}
                    onClick={() => importFileRef.current?.click()}
                    title="Import a Promptly export (.json), or a .txt / .md file with one fact per line"
                    className="border border-[var(--border)] text-[var(--text-muted)]"
                  >
                    {importMut.isPending && !pasteOpen ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    Import
                  </Button>
                  <input
                    ref={importFileRef}
                    type="file"
                    accept="application/json,.json,text/plain,.txt,text/markdown,.md"
                    className="hidden"
                    onChange={(e) => void handleImportFile(e)}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={importMut.isPending}
                    onClick={() => {
                      setActionError(null);
                      setPasteOpen(true);
                    }}
                    title="Paste facts from another assistant, one per line"
                    className="border border-[var(--border)] text-[var(--text-muted)]"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    Paste facts
                  </Button>
                  <Modal
                    open={pasteOpen}
                    onClose={() => setPasteOpen(false)}
                    title="Paste facts"
                    description="One fact per line — for example, memories copied from another assistant. Bullets and numbering are removed, and facts you already have are skipped."
                    dismissible={!pasteText.trim()}
                    footer={
                      <>
                        {actionError && (
                          <span className="mr-auto text-xs text-[var(--danger)]">
                            {actionError}
                          </span>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setPasteOpen(false)}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={!pasteText.trim() || importMut.isPending}
                          onClick={() => importMut.mutate({ text: pasteText })}
                        >
                          {importMut.isPending && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          )}
                          Import
                        </Button>
                      </>
                    }
                  >
                    <textarea
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      autoFocus
                      rows={10}
                      placeholder={"- User is a backend developer\n- User prefers concise answers\n- User lives in Perth"}
                      className={cn(
                        "w-full resize-y rounded-input border border-[var(--border)]",
                        "bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)]",
                        "placeholder:text-[var(--text-muted)] focus:border-[var(--highlight)] focus:outline-none"
                      )}
                    />
                  </Modal>
                </div>

                {/* Forget everything */}
                {memories.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={clearMut.isPending}
                    onClick={async () => {
                      const ok = await confirm({
                        title: "Forget everything?",
                        message:
                          "This permanently deletes all saved memories. It can't be undone.",
                        confirmLabel: "Forget all",
                        danger: true,
                      });
                      if (ok) clearMut.mutate();
                    }}
                    className="text-[var(--danger)] hover:bg-[var(--danger-bg)]"
                  >
                    {clearMut.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Forget everything
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Sub-components
// ──────────────────────────────────────────────────────────────────────────

interface MemoryRowProps {
  memory: Memory;
  editingId: string | null;
  editText: string;
  editCategory: string;
  onEditTextChange: (v: string) => void;
  onEditCategoryChange: (v: string) => void;
  onStartEdit: (m: Memory) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDelete: () => void;
  onPin: () => void;
  updatePending: boolean;
  deletePending: boolean;
  pinPending: boolean;
  selectMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
}

function MemoryRow({
  memory: m,
  editingId,
  editText,
  editCategory,
  onEditTextChange,
  onEditCategoryChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDelete,
  onPin,
  updatePending,
  deletePending,
  pinPending,
  selectMode,
  selected,
  onToggleSelect,
}: MemoryRowProps) {
  const isEditing = editingId === m.id;

  return (
    <li
      className={cn(
        "px-3 py-2.5 transition-colors",
        selected && "bg-[color-mix(in_srgb,var(--text)_4%,transparent)]"
      )}
    >
      {isEditing ? (
        /* ── Edit mode ────────────────────────────────────────────── */
        <div className="space-y-2">
          <div className="flex items-start gap-2">
            <textarea
              value={editText}
              onChange={(e) => onEditTextChange(e.target.value)}
              rows={2}
              maxLength={600}
              autoFocus
              className={cn(
                "flex-1 resize-y rounded-input border border-[var(--border)]",
                "bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)]",
                "focus:border-[var(--highlight)] focus:outline-none"
              )}
            />
            <button
              type="button"
              aria-label="Save"
              disabled={!editText.trim() || updatePending}
              onClick={onSaveEdit}
              className="mt-0.5 rounded p-1 text-[var(--accent-text)] hover:bg-[color-mix(in_srgb,var(--text)_7%,transparent)] disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="Cancel"
              onClick={onCancelEdit}
              className="mt-0.5 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <select
            value={editCategory}
            onChange={(e) => onEditCategoryChange(e.target.value)}
            className={cn(
              "h-7 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2 text-xs",
              "text-[var(--text)] focus:border-[var(--highlight)] focus:outline-none"
            )}
          >
            <option value="">No category</option>
            {MEMORY_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      ) : (
        /* ── View mode ────────────────────────────────────────────── */
        <div className="flex items-start gap-2">
          {/* Select checkbox */}
          {selectMode && (
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
            />
          )}

          {/* Pin indicator */}
          <button
            type="button"
            aria-label={m.pinned ? "Unpin" : "Pin"}
            disabled={pinPending}
            onClick={onPin}
            title={m.pinned ? "Pinned — always injected. Click to unpin." : "Pin to always inject"}
            className={cn(
              "mt-0.5 shrink-0 rounded p-0.5 transition-colors disabled:opacity-50",
              m.pinned
                ? "text-[var(--accent-text)]"
                : "text-[var(--border)] hover:text-[var(--text-muted)]"
            )}
          >
            <Pin className="h-3 w-3" fill={m.pinned ? "currentColor" : "none"} />
          </button>

          <div className="min-w-0 flex-1">
            <p className="text-sm text-[var(--text)]">{m.content}</p>
            {/* Provenance row */}
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {m.category && CATEGORY_LABELS[m.category] && (
                <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium uppercase tracking-wide text-[var(--accent-text)] bg-[color-mix(in_srgb,var(--text)_7%,transparent)]">
                  {CATEGORY_LABELS[m.category]}
                </span>
              )}
              {m.source === "auto" && (
                <span className="text-[10px] uppercase tracking-wide text-[var(--text-muted)]">
                  Auto
                </span>
              )}
              <span className="text-[10px] text-[var(--text-muted)]">
                {formatRelativeTime(m.created_at)}
              </span>
              {m.expires_at && (
                <span className="text-[10px] text-[var(--text-muted)]" title="It stops counting after this date">
                  · Until {new Date(m.expires_at).toLocaleDateString()}
                </span>
              )}
              {m.workspace_id && (
                <span className="text-[10px] text-[var(--text-muted)]" title="Only used in that workspace's chats">
                  · In one workspace
                </span>
              )}
              <FactPeople id={m.id} />
              <FactHistory id={m.id} />
              {m.times_used > 0 && (
                <span
                  className="text-[10px] text-[var(--text-muted)]"
                  title="How many chat turns this fact has been applied to"
                >
                  · Used {m.times_used}×
                </span>
              )}
              {isStale(m) && (
                <span
                  className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium uppercase tracking-wide text-amber-700 bg-amber-500/10 dark:text-amber-300"
                  title="Hasn't been applied to a chat in over 3 months — worth a quick check that it's still true"
                >
                  Stale
                </span>
              )}
              {m.source === "auto" && m.source_conversation_id && (
                <a
                  href={`/chat/${m.source_conversation_id}`}
                  title="Open source conversation"
                  target="_self"
                  className="text-[10px] text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                >
                  <ExternalLink className="inline h-2.5 w-2.5" />
                </a>
              )}
            </div>
          </div>

          {/* Action buttons */}
          {!selectMode && (
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                aria-label="Edit"
                onClick={() => onStartEdit(m)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Delete"
                disabled={deletePending}
                onClick={onDelete}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function ErrorBox({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-input border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]"
    >
      <span className="flex-1">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="rounded p-0.5 hover:bg-[var(--danger-bg)]"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

function ModeSelector({
  value,
  onChange,
  disabled,
}: {
  value: MemoryMode;
  onChange: (v: MemoryMode) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Memory mode"
      className="inline-flex rounded-input border border-[var(--border)] p-0.5"
    >
      {MODE_OPTIONS.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={cn(
              "rounded-[1.25rem] px-2.5 py-1 text-xs font-medium transition",
              "disabled:cursor-not-allowed disabled:opacity-60",
              active
                ? "bg-[var(--accent-strong)] text-white"
                : "text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]"
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
