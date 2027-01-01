import { RotateCcw, Search, TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button, IconButton, Input, Kbd, Switch } from "@/components/ui";
import { cn } from "@/lib/cn";
import { chordFor, chordFromEvent, parseChord, reservedNote, useActions, type ActionDef } from "@/lib/keys";
import { isMac } from "@/lib/keys/chords";
import { updateSettings, updateUiSettings, useSettings, useUiSetting } from "@/stores";
import { SectionTitle } from "./ui";

/** A chord in one canonical spelling, so "mod+k" and "ctrl+k" compare equal where they are the same key. */
export function normChord(chord: string | null | undefined): string | null {
  if (!chord) return null;
  const c = parseChord(chord);
  if (!c) return null;
  return [c.ctrl && "ctrl", c.alt && "alt", c.shift && "shift", c.meta && "meta", c.key].filter(Boolean).join("+");
}

/** The other actions that answer to the same chord. */
export function conflictsFor(actionId: string, chord: string | null, actions: ActionDef[]): ActionDef[] {
  const n = normChord(chord);
  if (!n) return [];
  return actions.filter((a) => a.id !== actionId && normChord(chordFor(a.id)) === n);
}

interface Pending {
  id: string;
  chord: string;
  conflicts: ActionDef[];
}

export function KeyboardSection() {
  const actions = useActions();
  const settings = useSettings();
  const overrides = settings?.keybindings ?? {};
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  const assign = (id: string, chord: string | null) => {
    const def = actions.find((a) => a.id === id);
    // Back to the default removes the override instead of storing a copy of it.
    const isDefault = chord !== null && normChord(chord) === normChord(def?.defaultChord);
    void updateSettings({ keybindings: { [id]: chord === null ? "" : isDefault ? null : chord } });
  };

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.key === "Escape") {
        setRecording(null);
        setHint(null);
        return;
      }
      const chord = chordFromEvent(e);
      if (!chord) return;
      const c = parseChord(chord);
      if (!c || !(c.ctrl || c.alt || c.meta || /^f\d+$/.test(c.key))) {
        setHint(`Hold ${isMac ? "⌘, ⌥ or ⌃" : "Ctrl or Alt"} with the key, so it doesn't fire while you type.`);
        return;
      }
      const conflicts = conflictsFor(recording, chord, actions);
      setRecording(null);
      setHint(null);
      if (conflicts.length) setPending({ id: recording, chord, conflicts });
      else assign(recording, chord);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, actions]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, ActionDef[]>();
    for (const a of actions) {
      const chord = chordFor(a.id) ?? "";
      if (q && !`${a.title} ${a.id} ${a.group ?? ""} ${chord}`.toLowerCase().includes(q)) continue;
      const g = a.group ?? "Other";
      map.set(g, [...(map.get(g) ?? []), a]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [actions, query]);

  const changed = Object.keys(overrides).length;
  const enterSends = useUiSetting<boolean>("composer.enterSends", true);

  return (
    <>
      <SectionTitle
        title="Keyboard"
        intro="Click Change, then press the keys you want. Esc cancels."
        action={
          <Button
            size="sm"
            disabled={changed === 0}
            onClick={() => void updateSettings({ keybindings: Object.fromEntries(Object.keys(overrides).map((k) => [k, null])) })}
          >
            Reset all
          </Button>
        }
      />
      <section aria-label="Message box" className="mb-5 rounded-card border border-border bg-surface px-4 py-3">
        <div className="flex items-center gap-3">
          <label htmlFor="kb-enter-sends" className="min-w-0 flex-1 text-sm text-fg">
            Enter sends the message
            <span className="block text-xs text-fg-subtle">
              {enterSends ? "Shift+Enter adds a new line." : "Off: Enter adds a new line, Shift+Enter sends."} {isMac ? "⌘" : "Ctrl"}+Enter always sends.
            </span>
          </label>
          <Switch
            id="kb-enter-sends"
            checked={enterSends}
            onChange={(on) => updateUiSettings({ composer: { enterSends: on ? null : false } })}
          />
        </div>
      </section>
      <Input
        aria-label="Search shortcuts"
        placeholder="Search shortcuts"
        leading={<Search />}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="mb-4"
      />
      {groups.length === 0 ? <p className="text-sm text-fg-muted">No shortcut matches "{query}".</p> : null}
      {groups.map(([group, list]) => (
        <section key={group} aria-label={group} className="mb-5">
          <h2 className="mb-1 text-sm font-semibold text-fg-muted">{group}</h2>
          <ul>
            {list.map((a) => {
              const chord = chordFor(a.id);
              const clashes = conflictsFor(a.id, chord, actions);
              const isRecording = recording === a.id;
              const overridden = a.id in overrides;
              return (
                <li key={a.id} className="set-row py-2!">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-fg">{a.title}</span>
                    {isRecording ? (
                      <span className="rounded-md border border-highlight bg-highlight-soft px-2 py-0.5 text-xs text-fg" aria-live="polite">
                        Press the new keys…
                      </span>
                    ) : chord ? (
                      <Kbd chord={chord} />
                    ) : (
                      <span className="text-xs text-fg-subtle">Not set</span>
                    )}
                    <Button
                      size="sm"
                      variant={isRecording ? "primary" : "secondary"}
                      aria-label={`Change shortcut for ${a.title}`}
                      onClick={() => {
                        setPending(null);
                        setHint(null);
                        setRecording(isRecording ? null : a.id);
                      }}
                    >
                      {isRecording ? "Cancel" : "Change"}
                    </Button>
                    <IconButton
                      size="sm"
                      label={`Reset shortcut for ${a.title}`}
                      icon={<RotateCcw />}
                      disabled={!overridden}
                      onClick={() => void updateSettings({ keybindings: { [a.id]: null } })}
                    />
                    <IconButton
                      size="sm"
                      label={`Remove shortcut for ${a.title}`}
                      icon={<X />}
                      disabled={!chord}
                      onClick={() => assign(a.id, null)}
                    />
                  </div>
                  {isRecording && hint ? <p className="mt-1 text-xs text-fg-subtle">{hint}</p> : null}
                  {(() => {
                    const note = reservedNote(chord);
                    return note ? (
                      <p className={cn("mt-1 text-xs", note.level === "system" ? "text-warning-text" : "text-fg-subtle")}>{note.text}</p>
                    ) : null;
                  })()}
                  {clashes.length ? (
                    <p className={cn("mt-1 flex items-center gap-1 text-xs text-warning-text")}>
                      <TriangleAlert className="size-3.5" />
                      Same keys as {clashes.map((c) => c.title).join(", ")}. Only one of them will run.
                    </p>
                  ) : null}
                  {pending?.id === a.id ? (
                    <div role="alert" aria-label="Shortcut conflict" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-warning-border bg-warning-soft px-2.5 py-1.5 text-xs text-fg">
                      <TriangleAlert className="size-3.5 text-warning-text" />
                      <span className="min-w-0 flex-1">
                        <Kbd chord={pending.chord} /> is already used by {pending.conflicts.map((c) => c.title).join(", ")}.
                      </span>
                      <Button
                        size="sm"
                        onClick={() => {
                          assign(pending.id, pending.chord);
                          setPending(null);
                        }}
                      >
                        Use it anyway
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setPending(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
