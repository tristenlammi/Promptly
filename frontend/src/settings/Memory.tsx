import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, History, MessageSquare, Pencil, Pin, PinOff, RotateCcw, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { MEMORY_CATEGORIES, memoryApi, type Memory as Fact, type MemoryEditOp, type MemoryImportResult } from "@/api/memory";
import { formatRelativeTime } from "@/components/files/helpers";
import { Button } from "@/components/shared/Button";
import { CheckRow } from "@/components/shared/CheckRow";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { Field, SearchField, Select, TextArea, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { Choice, More, Row, Rows, Switch } from "./parts";
import { usePrefs } from "./save";

type Mode = "off" | "auto" | "manual";
type Order = "recent" | "pinned" | "category";

/** The most the server keeps (memory/constants.py). */
const MOST = 200;
/** Not used for so long that it is worth a look. */
const OLD = 90 * 86_400_000;
const FIRST = 12;

const MODE: Record<Mode, string> = {
  auto: "What you say about yourself in a chat is kept, and used in the next one.",
  manual: "Only what you add here.",
  off: "Nothing is added or used. What is here stays.",
};
const WHY: Record<string, string> = { no_longer_true: "No longer true", expired: "Its date passed", stale: "Not used in 6 months", merged: "Merged into another", capacity: "Made room" };
const KINDS: Record<string, string> = Object.fromEntries(MEMORY_CATEGORIES.map((c) => [c.value, c.label]));

const wrong = (words: string) => (e: unknown) => void toast.error(apiErrorMessage(e, words));

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const key of ["memories", "memory-suggestions", "memory-past", "memory-profile"]) void qc.invalidateQueries({ queryKey: [key] });
  };
}

/** What Promptly knows about you, from one chat to the next. */
export function Memory() {
  const { settings, save } = usePrefs();
  const mode: Mode = settings.memory_mode ?? (settings.memory_enabled === false ? "off" : "auto");
  const on = mode !== "off";
  const { data: facts, isLoading } = useQuery({ queryKey: ["memories"], queryFn: memoryApi.list });
  return (
    <>
      <Rows>
        <Choice<Mode>
          at="memory-mode"
          title="Remember things about you"
          detail={MODE[mode]}
          value={mode}
          onChange={(v) => void save({ memory_mode: v, memory_enabled: v !== "off" })}
          options={[
            { value: "auto", label: "By itself" },
            { value: "manual", label: "Only by me" },
            { value: "off", label: "Off" },
          ]}
        />
        {mode === "auto" && (
          <Switch at="memory-ask" title="Ask first about health and money" checked={settings.memory_sensitive === "ask"} onChange={(ask) => void save({ memory_sensitive: ask ? "ask" : "save" })} />
        )}
      </Rows>
      <Suggestions />
      {/* What is kept stays to see, to take along and to delete with memory off (R-291). */}
      {on && <Add />}
      <Facts facts={facts ?? []} loading={isLoading} mode={mode} />
      <Profile />
      <More>
        {on && !!facts?.length && <InWords />}
        <Moving facts={facts ?? []} on={on} />
        <Learn />
        <Past />
      </More>
    </>
  );
}

/** Waiting for a yes: what is sensitive, and what your other apps gave. */
function Suggestions() {
  const refresh = useRefresh();
  const { data: rows = [] } = useQuery({ queryKey: ["memory-suggestions"], queryFn: memoryApi.suggestions });
  const answer = useMutation({
    mutationFn: async ({ id, yes }: { id: string; yes: boolean }) => void (await (yes ? memoryApi.approve(id) : memoryApi.dismiss(id))),
    onSuccess: refresh,
    onError: wrong("Couldn't do that. Try again."),
  });
  if (!rows.length) return null;
  return (
    <Rows title="May it keep this?" hint="Not used until you say yes.">
      {rows.map((m) => (
        <Row
          key={m.id}
          title={m.content}
          detail={
            m.source_ref?.url ? (
              <Link to={m.source_ref.url} className="hover:underline">
                From {m.source_ref.kind}: {m.source_ref.title}
              </Link>
            ) : (
              m.source_conversation_id && (
                <Link to={`/chat/${m.source_conversation_id}`} className="hover:underline">
                  From a chat
                </Link>
              )
            )
          }
        >
          <span className="flex gap-1">
            <Button size="sm" variant="ghost" aria-label={`No: ${m.content}`} disabled={answer.isPending} onClick={() => answer.mutate({ id: m.id, yes: false })}>
              No
            </Button>
            <Button size="sm" aria-label={`Yes: ${m.content}`} disabled={answer.isPending} onClick={() => answer.mutate({ id: m.id, yes: true })}>
              Yes
            </Button>
          </span>
        </Row>
      ))}
    </Rows>
  );
}

function Kind({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Select aria-label="What it is about" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">About anything</option>
      {MEMORY_CATEGORIES.map((c) => (
        <option key={c.value} value={c.value}>
          {c.label}
        </option>
      ))}
    </Select>
  );
}

function Add() {
  const refresh = useRefresh();
  const [text, setText] = useState("");
  const [kind, setKind] = useState("");
  const [pinned, setPinned] = useState(false);
  const add = useMutation({
    mutationFn: () => memoryApi.create(text.trim(), { category: kind || null, pinned }),
    onSuccess: () => {
      setText("");
      setKind("");
      setPinned(false);
      refresh();
    },
    onError: wrong("Couldn't keep that. Try again."),
  });
  return (
    <form
      id="set-memory-add"
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) add.mutate();
      }}
    >
      <span className="flex items-start gap-2">
        <TextArea
          aria-label="Tell it something"
          placeholder="Tell it something: I play the cello"
          rows={1}
          maxLength={600}
          className="set-one min-w-0 flex-1"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <Button type="submit" variant="primary" loading={add.isPending} disabled={!text.trim()}>
          Add
        </Button>
      </span>
      {text.trim() && (
        <span className="motion-fade-in flex flex-wrap items-center gap-2">
          <span className="w-44">
            <Kind value={kind} onChange={setKind} />
          </span>
          <Button type="button" size="sm" variant="ghost" aria-pressed={pinned} leftIcon={pinned ? <Check className="h-4 w-4" /> : <Pin className="h-4 w-4" />} onClick={() => setPinned(!pinned)}>
            Always in mind
          </Button>
        </span>
      )}
    </form>
  );
}

const ORDERS: { value: Order; label: string }[] = [
  { value: "recent", label: "Newest first" },
  { value: "pinned", label: "Always in mind first" },
  { value: "category", label: "By what it is about" },
];

function grouped(facts: Fact[], order: Order): { name?: string; facts: Fact[] }[] {
  const newest = [...facts].sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (order === "recent") return [{ facts: newest }];
  const parts =
    order === "pinned"
      ? [
          { name: "Always in mind", facts: newest.filter((f) => f.pinned) },
          { name: "The rest", facts: newest.filter((f) => !f.pinned) },
        ]
      : [...MEMORY_CATEGORIES.map((c) => ({ name: c.label, facts: newest.filter((f) => f.category === c.value) })), { name: "Anything else", facts: newest.filter((f) => !f.category || !KINDS[f.category]) }];
  return parts.filter((p) => p.facts.length);
}

function Facts({ facts, loading, mode }: { facts: Fact[]; loading: boolean; mode: Mode }) {
  const refresh = useRefresh();
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<Order>("recent");
  const [all, setAll] = useState(false);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [editing, setEditing] = useState<Fact | null>(null);

  const q = query.trim().toLowerCase();
  const found = q ? facts.filter((f) => f.content.toLowerCase().includes(q)) : facts;
  const groups = useMemo(() => grouped(found, order), [found, order]);
  // A great deal of them: the first few, then all on asking.
  let left = all || q || chosen ? Infinity : FIRST;

  const change = useMutation({ mutationFn: ({ id, ...patch }: { id: string } & Parameters<typeof memoryApi.update>[1]) => memoryApi.update(id, patch), onSuccess: refresh, onError: wrong("Couldn't change that. Try again.") });
  const remove = useMutation({
    mutationFn: async (gone: Fact[]) => {
      if (gone.length === 1) await memoryApi.remove(gone[0].id);
      else await memoryApi.bulkRemove(gone.map((f) => f.id));
      return gone;
    },
    onSuccess: (gone) => {
      setChosen(null);
      refresh();
      toast.info(gone.length === 1 ? "Forgotten" : `${gone.length} forgotten`, {
        action: {
          label: "Undo",
          onClick: () =>
            void Promise.all(gone.map((f) => memoryApi.create(f.content, { category: f.category, pinned: f.pinned })))
              .catch(wrong("Couldn't put all of it back."))
              .finally(refresh),
        },
      });
    },
    onError: wrong("Couldn't delete that. Try again."),
  });

  return (
    <section id="set-memory-facts" className="flex flex-col gap-2">
      <div className="flex min-h-9 flex-wrap items-center gap-2 px-1">
        <h2 className="ui-heading flex-1 whitespace-nowrap">
          What it knows
          {facts.length > 0 && <span className="ui-small ml-2 font-normal">{facts.length >= MOST * 0.9 ? `${facts.length} of ${MOST}. When it is full, what is used least goes.` : facts.length}</span>}
        </h2>
        {chosen ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setChosen(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" disabled={!chosen.size} loading={remove.isPending} onClick={() => remove.mutate(facts.filter((f) => chosen.has(f.id)))}>
              Delete {chosen.size || ""}
            </Button>
          </>
        ) : (
          facts.length > 1 && (
            <MenuButton
              label="Order and choose"
              items={[...ORDERS.map((o): MenuItem => ({ label: o.label, checked: order === o.value, onSelect: () => setOrder(o.value) })), { type: "divider" }, { label: "Choose several", onSelect: () => setChosen(new Set()) }]}
            />
          )
        )}
      </div>
      {facts.length > 6 && <SearchField label="Search what it knows" placeholder="Search" value={query} onChange={setQuery} />}
      {loading ? (
        <SkeletonRows count={5} label="Loading" />
      ) : !facts.length ? (
        <div className="ui-card">
          <EmptyState compact title="Nothing yet" description={mode === "auto" ? "It comes by itself as you chat. Or say: remember that…" : "Add something above."} />
        </div>
      ) : !found.length ? (
        <EmptyState compact title="Nothing like that" />
      ) : (
        groups.map((g) => {
          const show = g.facts.slice(0, left);
          left -= show.length;
          if (!show.length) return null;
          return (
            <Rows key={g.name ?? "all"} title={g.name}>
              {show.map((f) =>
                chosen ? (
                  <CheckRow
                    key={f.id}
                    plain
                    title={f.content}
                    done={chosen.has(f.id)}
                    onChange={(yes) =>
                      setChosen((was) => {
                        const next = new Set(was);
                        if (yes) next.add(f.id);
                        else next.delete(f.id);
                        return next;
                      })
                    }
                  />
                ) : (
                  <OneFact key={f.id} fact={f} onEdit={() => setEditing(f)} onPin={() => change.mutate({ id: f.id, pinned: !f.pinned })} onDelete={() => remove.mutate([f])} />
                ),
              )}
            </Rows>
          );
        })
      )}
      {!all && !q && !chosen && facts.length > FIRST && (
        <button type="button" className="set-more" onClick={() => setAll(true)}>
          Show all {facts.length}
        </button>
      )}
      <Edit
        fact={editing}
        busy={change.isPending}
        onClose={() => setEditing(null)}
        onSave={(content, category) => editing && change.mutate({ id: editing.id, content, category }, { onSuccess: () => setEditing(null) })}
      />
    </section>
  );
}

function OneFact({ fact: f, onEdit, onPin, onDelete }: { fact: Fact; onEdit: () => void; onPin: () => void; onDelete: () => void }) {
  const navigate = useNavigate();
  const [past, setPast] = useState(false);
  const { data: people } = useQuery({ queryKey: ["memory-people"], queryFn: memoryApi.peopleLinks, staleTime: 60_000 });
  const about = [
    f.pinned && "Always in mind",
    people?.[f.id]?.join(", "),
    f.category && KINDS[f.category],
    f.expires_at && `Until ${new Date(f.expires_at).toLocaleDateString()}`,
    f.workspace_id && "In one workspace",
    f.times_used > 0 ? `Used ${f.times_used} times` : formatRelativeTime(f.created_at),
    Date.now() - new Date(f.last_used_at ?? f.created_at).getTime() > OLD && "Still true?",
  ].filter(Boolean);
  const items: MenuItem[] = [
    { label: "Change", icon: Pencil, onSelect: onEdit },
    { label: f.pinned ? "Not always in mind" : "Always in mind", icon: f.pinned ? PinOff : Pin, onSelect: onPin },
    { label: "What it used to say", icon: History, onSelect: () => setPast(true) },
    ...(f.source_conversation_id ? [{ label: "The chat it came from", icon: MessageSquare, onSelect: () => navigate(`/chat/${f.source_conversation_id}`) }] : []),
    { type: "divider" },
    { label: "Delete", icon: Trash2, danger: true, onSelect: onDelete },
  ];
  return (
    <>
      <div className="ui-rowbox">
        <button type="button" className="ui-row" data-two="" onClick={onEdit}>
          <span className="min-w-0 flex-1">
            <span className="ui-row-title block [overflow-wrap:anywhere]">{f.content}</span>
            <span className="ui-row-second block">{about.join(" · ")}</span>
          </span>
        </button>
        <span className="pr-2">
          <MenuButton label={`More about: ${f.content}`} items={items} />
        </span>
      </div>
      <Used fact={f} open={past} onClose={() => setPast(false)} />
    </>
  );
}

function Edit({ fact, busy, onClose, onSave }: { fact: Fact | null; busy: boolean; onClose: () => void; onSave: (content: string, category: string | null) => void }) {
  return (
    <Dialog open={!!fact} onClose={onClose} title="Change this">
      {fact && <EditForm key={fact.id} fact={fact} busy={busy} onClose={onClose} onSave={onSave} />}
    </Dialog>
  );
}

function EditForm({ fact, busy, onClose, onSave }: { fact: Fact; busy: boolean; onClose: () => void; onSave: (content: string, category: string | null) => void }) {
  const [text, setText] = useState(fact.content);
  const [kind, setKind] = useState(fact.category ?? "");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSave(text.trim(), kind || null);
      }}
    >
      <TextArea aria-label="What it knows" rows={3} maxLength={600} value={text} onChange={(e) => setText(e.target.value)} />
      <Field label="What it is about">
        <Kind value={kind} onChange={setKind} />
      </Field>
      <span className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!text.trim()}>
          Save
        </Button>
      </span>
    </form>
  );
}

/** What it said before, and back to it. */
function Used({ fact, open, onClose }: { fact: Fact; open: boolean; onClose: () => void }) {
  const refresh = useRefresh();
  const { data: before, isLoading } = useQuery({ queryKey: ["memory-history", fact.id], queryFn: () => memoryApi.history(fact.id), enabled: open });
  const back = useMutation({
    mutationFn: (version: string) => memoryApi.restoreVersion(fact.id, version),
    onSuccess: () => {
      onClose();
      refresh();
    },
    onError: wrong("Couldn't put that back. Try again."),
  });
  return (
    <Dialog open={open} onClose={onClose} title="What it used to say" description={fact.content}>
      {isLoading ? (
        <SkeletonRows count={2} label="Loading" />
      ) : !before?.length ? (
        <EmptyState compact title="It hasn't changed" />
      ) : (
        <Rows>
          {before.map((v) => (
            <Row key={v.id} title={v.content} detail={`Until ${new Date(v.replaced_at).toLocaleDateString()}`}>
              <Button size="sm" disabled={back.isPending} onClick={() => back.mutate(v.id)}>
                Use this
              </Button>
            </Row>
          ))}
        </Rows>
      )}
    </Dialog>
  );
}

/** What it always has in mind, written from the facts each night. */
function Profile() {
  const refresh = useRefresh();
  const { data: profile } = useQuery({ queryKey: ["memory-profile"], queryFn: memoryApi.profile });
  const again = useMutation({ mutationFn: memoryApi.rebuildProfile, onSuccess: refresh, onError: wrong("Couldn't write that. Try again.") });
  return (
    <Rows
      title="You, in short"
      hint="Written each night from what it knows. Something wrong? Change the fact, and this follows."
      action={
        <Button size="sm" variant="ghost" loading={again.isPending} onClick={() => again.mutate()}>
          Rewrite
        </Button>
      }
    >
      <p id="set-memory-profile" className="p-3 text-[length:var(--t-body)]">
        {profile?.content ?? <span className="text-[var(--text-muted)]">Nothing yet. It is written overnight, once it knows something.</span>}
      </p>
    </Rows>
  );
}

/** "Forget everything about my old job." First what it would do, then a yes. */
function InWords() {
  const refresh = useRefresh();
  const [text, setText] = useState("");
  const [plan, setPlan] = useState<MemoryEditOp[] | null>(null);
  const ask = useMutation({ mutationFn: () => memoryApi.instruct(text.trim()), onSuccess: setPlan, onError: wrong("Couldn't work that out. Try again.") });
  const doIt = useMutation({
    mutationFn: memoryApi.applyInstruction,
    onSuccess: () => {
      refresh();
      setPlan(null);
      setText("");
      toast.success("Changed");
    },
    onError: wrong("Couldn't change that. Try again."),
  });
  const WORD = { delete: "Forget", update: "Change", add: "Add" };
  return (
    <Rows title="Change it in your own words">
      <Row at="memory-instruct" title="Say what should change" detail="You see what it would do first." under>
        <form
          className="flex w-full gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) ask.mutate();
          }}
        >
          <TextInput
            aria-label="Say what should change"
            placeholder="Forget everything about my old job"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPlan(null);
            }}
          />
          <Button type="submit" loading={ask.isPending} disabled={!text.trim()}>
            Look
          </Button>
        </form>
      </Row>
      {plan?.map((c, i) => (
        <Row
          key={`${c.op}-${c.id ?? i}`}
          title={
            <>
              {c.before && <s className="text-[var(--text-muted)]">{c.before}</s>} {c.after}
            </>
          }
          detail={WORD[c.op]}
        />
      ))}
      {plan && (
        <Row title={plan.length ? "" : "Nothing it knows is about that."}>
          <span className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setPlan(null)}>
              {plan.length ? "Cancel" : "OK"}
            </Button>
            {!!plan.length && (
              <Button size="sm" variant="primary" loading={doIt.isPending} onClick={() => doIt.mutate(plan)}>
                Do it
              </Button>
            )}
          </span>
        </Row>
      )}
    </Rows>
  );
}

/** Tidy, bring in, take along, and forget it all. */
function Moving({ facts, on }: { facts: Fact[]; on: boolean }) {
  const refresh = useRefresh();
  const file = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const tidy = useMutation({
    mutationFn: memoryApi.consolidate,
    onSuccess: (r) => {
      refresh();
      toast.success(r.merged_groups ? `Tidied: ${r.removed} that said the same ${r.removed === 1 ? "is" : "are"} gone.` : "Nothing to tidy.");
    },
    onError: wrong("Couldn't tidy up. Try again."),
  });
  const bring = useMutation({
    mutationFn: (from: { items: unknown[] } | { text: string }) => ("text" in from ? memoryApi.importText(from.text) : memoryApi.import(from.items)),
    onSuccess: (r: MemoryImportResult) => {
      refresh();
      setPasting(false);
      setText("");
      const more = [r.updated && `${r.updated} updated`, r.skipped && `${r.skipped} it already knew`, r.errors && `${r.errors} didn't work`].filter(Boolean).join(", ");
      toast[r.errors ? "warning" : "success"](`${r.imported} brought in${more ? `, ${more}` : ""}`);
    },
    onError: wrong("Couldn't bring that in. Try again."),
  });
  const clear = useMutation({ mutationFn: memoryApi.clear, onSuccess: refresh, onError: wrong("Couldn't clear it. Try again.") });

  const read = async (f: File) => {
    const words = await f.text().catch(() => "");
    if (!words.trim()) return void toast.error("That file is empty.");
    if (!/\.json$/i.test(f.name) && f.type !== "application/json") return bring.mutate({ text: words });
    try {
      const got = JSON.parse(words) as unknown;
      const items = Array.isArray(got) ? got : (got as { memories?: unknown[] } | null)?.memories;
      if (Array.isArray(items)) return bring.mutate({ items });
    } catch {
      /* said below */
    }
    toast.error("That isn't a file from Promptly's memory.");
  };

  return (
    <>
      <Rows title="Tidy and move">
        {on && facts.length > 1 && (
          <Row at="memory-tidy" title="Tidy up" detail="AI puts together what says the same thing.">
            <Button size="sm" loading={tidy.isPending} onClick={() => tidy.mutate()}>
              Tidy up
            </Button>
          </Row>
        )}
        <Row at="memory-import" title="Bring in from another assistant" detail="Paste it, or take a file.">
          <span className="flex gap-2">
            <Button size="sm" disabled={bring.isPending} onClick={() => file.current?.click()}>
              File
            </Button>
            <Button size="sm" onClick={() => setPasting(true)}>
              Paste
            </Button>
          </span>
          <input
            ref={file}
            type="file"
            aria-label="File with facts"
            accept="application/json,.json,text/plain,.txt,text/markdown,.md"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void read(f);
            }}
          />
        </Row>
        <Row at="memory-export" title="Take along" detail="Everything it knows, in a file.">
          <Button size="sm" disabled={!facts.length} onClick={() => void memoryApi.exportFile().catch(wrong("Couldn't make the file. Try again."))}>
            Save a file
          </Button>
        </Row>
        <Row at="memory-clear" title="Forget everything" detail="This can't be undone.">
          <Button
            size="sm"
            variant="danger"
            disabled={!facts.length}
            loading={clear.isPending}
            onClick={async () => {
              if (await confirm({ title: "Forget everything?", message: "All it knows about you is deleted. This can't be undone.", confirmLabel: "Forget everything", danger: true })) clear.mutate();
            }}
          >
            Forget
          </Button>
        </Row>
      </Rows>
      <Dialog
        open={pasting}
        onClose={() => setPasting(false)}
        title="Paste what another assistant knows"
        description="One thing on each line. What it already knows is left out."
        dismissible={!text.trim()}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPasting(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={bring.isPending} disabled={!text.trim()} onClick={() => bring.mutate({ text })}>
              Bring in
            </Button>
          </>
        }
      >
        <TextArea aria-label="What another assistant knows" rows={9} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Plays the cello\nLikes short answers\nLives near the sea"} />
      </Dialog>
    </>
  );
}

const SOURCES = [
  { key: "mail", label: "Mail", about: "What you sent or starred" },
  { key: "calendar", label: "Calendar", about: "Events you made" },
  { key: "health", label: "Health", about: "Conditions, allergies and medicines" },
] as const;

/** From other apps and older chats: off by itself, and it always asks. */
function Learn() {
  const qc = useQueryClient();
  const refresh = useRefresh();
  const { data } = useQuery({ queryKey: ["memory-learning"], queryFn: memoryApi.learning });
  const change = useMutation({ mutationFn: memoryApi.setLearning, onSuccess: (next) => qc.setQueryData(["memory-learning"], next), onError: wrong("Couldn't change that. Try again.") });
  const look = useMutation({
    mutationFn: memoryApi.checkLearning,
    onSuccess: (n) => {
      toast.info(n ? `${n} to look at, at the top.` : "Nothing new.");
      refresh();
    },
    onError: wrong("Couldn't look just now."),
  });
  const older = useMutation({ mutationFn: memoryApi.readOlderChats, onError: wrong("Couldn't start that. Try again.") });
  return (
    <Rows
      title="Learn from more"
      hint="It reads them with the model for remembering, which may be a cloud service, and asks you before it keeps anything."
      action={
        data && (data.mail || data.calendar || data.health) ? (
          <Button size="sm" variant="ghost" loading={look.isPending} onClick={() => look.mutate()}>
            Look now
          </Button>
        ) : undefined
      }
    >
      <div id="set-memory-sources">
        {data &&
          SOURCES.map(({ key, label, about }) => {
            const no = key === "mail" && !data.mail_allowed;
            return (
              <ToggleRow
                key={key}
                title={label}
                detail={no ? "An admin turned off that AI reads mail" : about}
                checked={data[key]}
                disabled={no || change.isPending}
                onChange={(v) => change.mutate({ mail: data.mail, calendar: data.calendar, health: data.health, [key]: v })}
              />
            );
          })}
      </div>
      <Row at="memory-old-chats" title="Older chats" detail={older.data === undefined ? "The last 90 days, a few at a time." : `${older.data} ${older.data === 1 ? "chat" : "chats"} to read. What it finds comes by itself.`}>
        {older.data === undefined && (
          <Button size="sm" loading={older.isPending} onClick={() => older.mutate()}>
            Read them
          </Button>
        )}
      </Row>
    </Rows>
  );
}

/** Kept for the record, and each can come back. */
function Past() {
  const refresh = useRefresh();
  const { data: rows = [] } = useQuery({ queryKey: ["memory-past"], queryFn: memoryApi.past });
  const back = useMutation({ mutationFn: (id: string) => memoryApi.restore(id), onSuccess: refresh, onError: wrong("Couldn't put that back. Try again.") });
  if (!rows.length) return <span id="set-memory-old" />;
  return (
    <div id="set-memory-old">
      <Rows title="No longer true" hint="Not used any more.">
        {rows.map((m) => (
          <Row key={m.id} title={m.content} detail={[WHY[m.retired_reason ?? ""] ?? "No longer used", m.valid_until && new Date(m.valid_until).toLocaleDateString()].filter(Boolean).join(", ")}>
            <IconButton label={`Put back: ${m.content}`} icon={RotateCcw} disabled={back.isPending} onClick={() => back.mutate(m.id)} />
          </Row>
        ))}
      </Rows>
    </div>
  );
}
