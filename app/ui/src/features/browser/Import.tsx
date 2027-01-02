import { Check, Copy, FileText, Globe, KeyRound, TriangleAlert, Undo2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, Dialog, SegmentedControl, Spinner, toast } from "@/components/ui";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/cn";
import { isMac } from "@/lib/keys/chords";
import type { PpImportPlace, PpImportStep, PpWebState } from "@/lib/shell";
import { web } from "./store";
import { closeImport, count, FILE, importing, leftOut, startImport, summary, undoImport, unlockFirst, useImport } from "./importing";

const TITLES = {
  choose: "Bring your things over",
  locked: "Open your vault first",
  running: "Bringing your things over",
  done: "Your things are here",
  passwords: "Bring your passwords",
};

/** "Import from another browser": choosing, how far it is, and what came of it. */
export function ImportDialog({ state }: { state: PpWebState }) {
  const s = useImport();
  useEffect(() => {
    const on = (e: WindowEventMap["pp-shell:web-import"]) => useImport.setState({ step: e.detail });
    window.addEventListener("pp-shell:web-import", on);
    return () => window.removeEventListener("pp-shell:web-import", on);
  }, []);

  // The vault was opened to go on with this: it does once it is unlocked, or asks again when the
  // vault was closed without.
  const { unlocked, panel } = state;
  const { waiting } = s;
  const seen = useRef(false);
  useEffect(() => {
    if (!waiting) return void (seen.current = false);
    if (unlocked) {
      if (panel === "vault") void web("panel", {});
      void startImport();
    } else if (panel === "vault") seen.current = true;
    else if (seen.current) useImport.setState({ waiting: false });
  }, [waiting, unlocked, panel]);

  const nothing = s.result && !s.result.bookmarks?.added && !s.result.history?.pages;
  return (
    <Dialog
      open={s.open && !waiting}
      onOpenChange={(o) => !o && closeImport()}
      title={s.stage === "done" && (nothing || s.undone) ? (s.undone ? "The bookmarks are gone again" : "Nothing new came over") : TITLES[s.stage]}
      footer={<Footer />}
    >
      {s.stage === "choose" ? <Choose /> : s.stage === "locked" ? <Locked /> : s.stage === "running" ? <Running step={s.step} /> : s.stage === "done" ? <Done /> : <Passwords />}
    </Dialog>
  );
}

function Footer() {
  const s = useImport();
  const close = (label: string, main = false) => (
    <Button variant={main ? "primary" : "ghost"} onClick={closeImport}>
      {label}
    </Button>
  );
  switch (s.stage) {
    case "choose":
      return (
        <>
          {close("Cancel")}
          <Button variant="primary" disabled={!s.sources || (s.from !== FILE && !s.bookmarks && !s.history)} onClick={() => void startImport()}>
            {s.from === FILE ? "Choose the file" : "Import"}
          </Button>
        </>
      );
    case "locked":
      return (
        <>
          <Button variant="ghost" onClick={() => void startImport(true)}>
            Go on without it
          </Button>
          <Button variant="primary" icon={<KeyRound />} onClick={unlockFirst}>
            Open the vault
          </Button>
        </>
      );
    case "running":
      return (
        <>
          {s.step?.step === "vault" ? null : (
            <Button variant="ghost" onClick={() => void importing({ do: "stop" })}>
              Stop
            </Button>
          )}
          {close("Go on browsing")}
        </>
      );
    case "done":
      return (
        <>
          {s.result?.bookmarks?.added && !s.undone ? (
            <Button variant="ghost" icon={<Undo2 />} loading={s.undoing} onClick={() => void undoImport()}>
              Undo the bookmarks
            </Button>
          ) : null}
          {close("Done", true)}
        </>
      );
    case "passwords":
      return (
        <>
          <Button variant="ghost" onClick={() => useImport.setState({ stage: s.result ? "done" : "choose" })}>
            Back
          </Button>
          <Button
            variant="primary"
            icon={<KeyRound />}
            onClick={() => {
              closeImport();
              void importing({ do: "passwords" });
            }}
          >
            I have the file
          </Button>
        </>
      );
  }
}

const heading = "mb-1.5 mt-4 text-sm font-medium text-fg";

function Choose() {
  const s = useImport();
  const file = s.from === FILE;
  const label = useId();
  const list = useRef<HTMLDivElement>(null);
  const found = !!s.sources;
  // The first thing to choose has the keyboard, not the button that closes this.
  useEffect(() => list.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus(), [found]);
  if (!s.sources)
    return (
      <div className="flex h-40 items-center justify-center">
        <Spinner label="Looking for browsers" />
      </div>
    );
  const all = [
    ...s.sources.map((x) => ({ id: x.id, name: x.browser, about: x.profile, icon: <Globe /> })),
    { id: FILE, name: "A bookmarks file", about: "From any browser", icon: <FileText /> },
  ];
  return (
    <>
      {s.error ? (
        <p role="alert" className="mb-2 text-sm text-danger-text">
          {s.error}
        </p>
      ) : null}
      <p id={label} className="mb-2 text-sm text-fg-muted">
        {s.sources.length ? "Nothing is read until you press Import, and nothing changes in the other browser." : "No other browser was found on this computer. You can still bring a file with bookmarks."}
      </p>
      <div ref={list} role="radiogroup" aria-labelledby={label} className="grid grid-cols-2 gap-1.5" onKeyDown={(e) => step(e, all.map((a) => a.id))}>
        {all.map((a) => {
          const on = a.id === s.from;
          return (
            <button
              key={a.id}
              type="button"
              role="radio"
              data-from={a.id}
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => useImport.setState({ from: a.id })}
              className={cn(
                "flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors focus-ring [&>svg]:size-4 [&>svg]:shrink-0",
                on ? "border-highlight bg-highlight-soft [&>svg]:text-accent-text" : "border-border hover:bg-hover [&>svg]:text-fg-subtle",
              )}
            >
              {a.icon}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-fg">{a.name}</span>
                {a.about ? (
                  <span className="block truncate text-xs text-fg-muted" title={a.about}>
                    {a.about}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      {file ? null : (
        <>
          <h3 className={heading}>What to bring</h3>
          <div className="flex flex-col gap-1.5">
            <Checkbox checked={s.bookmarks} onChange={(bookmarks) => useImport.setState({ bookmarks })} label="Bookmarks" />
            <Checkbox checked={s.history} onChange={(history) => useImport.setState({ history })} label="History" description="So the address box knows the pages you go to." />
            <div className="flex items-center gap-2 text-sm">
              <KeyRound className="size-3.5 shrink-0 text-fg-subtle" />
              <span className="flex-1 text-fg-muted">Passwords take one step of your own</span>
              <Button size="sm" onClick={() => useImport.setState({ stage: "passwords" })}>
                Show me how
              </Button>
            </div>
          </div>
        </>
      )}
      {file || s.bookmarks ? (
        <>
          <h3 className={heading}>Where the bookmarks go</h3>
          <SegmentedControl<PpImportPlace>
            aria-label="Where the bookmarks go"
            value={s.place}
            onChange={(place) => useImport.setState({ place })}
            segments={[
              { value: "folder", label: "In a folder of their own" },
              { value: "bar", label: "Straight on the bar" },
            ]}
          />
          <p className="mb-1 mt-1.5 text-xs text-fg-subtle">
            {s.place === "folder" ? "One folder on your bookmarks bar holds all of them, with the folders you had." : "What was on the other bar goes on yours, and the rest in Other bookmarks."}
          </p>
        </>
      ) : null}
    </>
  );
}

/** The arrow keys choose, as in every list of one choice. */
function step(e: React.KeyboardEvent<HTMLElement>, ids: string[]) {
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!by) return;
  e.preventDefault();
  const from = ids[(ids.indexOf(useImport.getState().from) + by + ids.length) % ids.length]!;
  useImport.setState({ from });
  e.currentTarget.querySelector<HTMLElement>(`[data-from="${CSS.escape(from)}"]`)?.focus();
}

function Locked() {
  return (
    <p className="pb-2 text-sm text-fg-muted">
      Your bookmarks are kept in your vault, so that only you can read them and they are on your other devices too. Unlock it, and the import goes on by itself. Without it they are only on this computer until you next unlock the vault.
    </p>
  );
}

const STEPS: Record<PpImportStep["step"], string> = {
  reading: "Reading the bookmarks",
  bookmarks: "Saving the bookmarks",
  history: "Bringing the history",
  vault: "Putting them in your vault",
  undo: "Taking the bookmarks away",
};

function Running({ step }: { step: PpImportStep | null }) {
  const known = !!step?.of;
  const label = step ? STEPS[step.step] : "Starting";
  return (
    <div className="pb-4 pt-2">
      <p className="mb-2 text-sm text-fg" role="status">
        {label}
      </p>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={known ? step.of : undefined} aria-valuenow={known ? step.done : undefined} className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full bg-accent transition-[width] duration-200", !known && "w-1/3 animate-pulse")} style={known ? { width: `${(100 * step.done) / step.of}%` } : undefined} />
      </div>
      <p className="mt-1.5 h-4 text-xs tabular-nums text-fg-subtle">
        {known ? `${step.done.toLocaleString("en")} of ${step.of.toLocaleString("en")}` : step?.step === "vault" ? "With thousands of bookmarks this takes a minute." : ""}
      </p>
    </div>
  );
}

function Done() {
  const { result: r, undone, undoing, step, place } = useImport();
  if (!r) return null;
  if (undoing) return <Running step={step} />;
  const b = r.bookmarks;
  const left = leftOut(r);
  const lines: string[] = [];
  if (b?.added && !undone) lines.push(`${count(b.added, "bookmark", "bookmarks")}, ${place === "folder" ? `in the folder ${r.from ? `"${r.from}"` : `"Imported bookmarks"`} on your bar` : "in the places they had"}`);
  if (r.history?.pages) lines.push(count(r.history.pages, "page of history", "pages of history"));
  return (
    <div className="pb-2 text-sm">
      {r.stopped ? <p className="mb-2 text-fg-muted">You stopped it before the end. Import again for the rest.</p> : null}
      {lines.length ? (
        <ul className="flex flex-col gap-1.5" aria-label={summary(r)}>
          {lines.map((l) => (
            <li key={l} className="flex items-start gap-2 text-fg">
              <Check className="mt-0.5 size-4 shrink-0 text-success-text" />
              {l}
            </li>
          ))}
        </ul>
      ) : null}
      {r.problems.map((p) => (
        <p key={p} role="alert" className="mt-2 flex items-start gap-2 text-fg">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-text" />
          {p}
        </p>
      ))}
      {b?.added && !undone && !b.in_vault ? <p className="mt-2 text-fg-muted">The bookmarks are on this computer now, and go to your vault when it is next unlocked and online.</p> : null}
      {left.length && !undone ? (
        <div className="mt-3 rounded-lg bg-subtle px-3 py-2">
          <p className="font-medium text-fg">What did not come along</p>
          <ul className="mt-1 list-disc pl-4 text-fg-muted">
            {left.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {!lines.length && !left.length && !r.problems.length && !undone ? <p className="text-fg-muted">There were no bookmarks or history there.</p> : null}
      {undone ? null : (
        <div className="mt-3 flex items-center gap-3 border-t border-border-subtle pt-3">
          <span className="flex-1 text-fg-muted">Your passwords are still in the other browser.</span>
          <Button size="sm" icon={<KeyRound />} onClick={() => useImport.setState({ stage: "passwords" })}>
            Bring them too
          </Button>
        </div>
      )}
    </div>
  );
}

/** Where each browser lets its passwords out. */
const EXPORT: Record<string, { at: string; then: string }> = {
  Chrome: { at: "chrome://password-manager/settings", then: "Next to Export passwords, press Download file." },
  Edge: { at: "edge://settings/autofill/passwords", then: "Open the three dots above the list and choose Export passwords." },
  Brave: { at: "brave://password-manager/settings", then: "Next to Export passwords, press Download file." },
  Firefox: { at: "about:logins", then: "Open the three dots at the top right and choose Export passwords." },
};

function Passwords() {
  const { sources, from } = useImport();
  const [name, setName] = useState(() => sources?.find((s) => s.id === from)?.browser ?? "Chrome");
  const { at, then } = EXPORT[name]!;
  const copy = async () => {
    if (await copyText(at)) toast.success(`Copied. Paste it in ${name}'s address box`);
  };
  return (
    <div className="pb-2 text-sm">
      <p className="mb-3 text-fg-muted">Browsers lock passwords to themselves, and Promptly does not break that lock. You let them out yourself, into a file.</p>
      <SegmentedControl aria-label="The browser your passwords are in" value={name} onChange={setName} segments={Object.keys(EXPORT).map((value) => ({ value, label: value }))} />
      <ol className="mt-3 flex list-decimal flex-col gap-2.5 pl-5 text-fg marker:text-fg-subtle">
        <li>
          In {name}, go to this address:
          <span className="mt-1 flex items-center gap-2">
            <code className="min-w-0 select-text truncate rounded-md bg-subtle px-2 py-1 font-mono text-xs">{at}</code>
            <Button size="sm" icon={<Copy />} onClick={() => void copy()}>
              Copy
            </Button>
          </span>
        </li>
        <li>{then}</li>
        <li>Come back here and press <b className="font-semibold">I have the file</b>. Your vault opens, and you choose the file there.</li>
        <li>
          <b className="font-semibold">Then delete the file.</b> Anyone who opens it can read every password in it. Empty the {isMac ? "Trash" : "Recycle Bin"} too.
        </li>
      </ol>
    </div>
  );
}
