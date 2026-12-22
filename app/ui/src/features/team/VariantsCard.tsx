import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { href, navigate } from "@/app/router";
import { Button, ConfirmDialog, Dialog, IconButton, SegmentedControl, Skeleton, Spinner, Textarea } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Item, VariantAnswer, VariantOption, VariantPicture, VariantsState } from "@/protocol";
import { pictureChoices, pictureFor, sizeLabel, useVariantPicture } from "./variantPictures";

const card = "overflow-hidden rounded-lg border border-accent-border bg-surface";
const quietBox = "flex min-h-[120px] flex-col items-center justify-center gap-1.5 rounded-md border border-border bg-subtle px-3 py-4 text-center text-xs text-fg-muted";

const ANSWERED: Record<Exclude<VariantsState["state"], "open">, string> = {
  picked: "Chosen",
  mix_asked: "Mix asked",
  dropped: "Dropped",
};

/** What the header says on the right: how far along the versions are, or how the person answered. */
function stateLabel(options: readonly VariantOption[], state: VariantsState): string {
  if (state.state !== "open") return ANSWERED[state.state];
  const ready = options.filter((o) => o.state === "ready").length;
  if (options.some((o) => o.state === "working")) return `${ready} of ${options.length} ready`;
  return ready ? "Choose one" : "None to choose";
}

const versionTitle = (index: number, option: VariantOption) => `Version ${index + 1} · ${option.helper}`;
const pictureAlt = (index: number, option: VariantOption, p: VariantPicture) => `Version ${index + 1} by ${option.helper}, ${p.size}, ${p.theme}`;

/**
 * Versions of one piece of work, made side by side by helpers, each with real pictures. While
 * the set is open the person compares them and chooses one, asks for a mix, or drops them
 * all. Once answered it is only read.
 */
export function VariantsCard({ item }: { item: Item }) {
  const kind = item.kind.type === "variants" ? item.kind : null;
  const options = kind?.options ?? [];
  const choices = pictureChoices(options);
  const [size, setSize] = useState<string | null>(null);
  const [theme, setTheme] = useState<string | null>(null);
  const [large, setLarge] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<{ kind: "pick"; index: number } | { kind: "drop" } | null>(null);
  const [mixing, setMixing] = useState(false);
  const [mix, setMix] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!kind) return null;

  const { brief, state } = kind;
  const open = state.state === "open";
  // The largest size and the light theme, until the person picks another that is still on offer.
  const shownSize = size && choices.sizes.includes(size) ? size : choices.sizes[choices.sizes.length - 1];
  const shownTheme = theme && choices.themes.includes(theme) ? theme : choices.themes[0];

  /** Sends the answer. What the engine could not do is said under the buttons. */
  const send = async (answer: VariantAnswer) => {
    setBusy(true);
    setError(null);
    try {
      await call("team.variant_answer", { thread_id: item.thread_id, item_id: item.id, answer });
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  };
  const sendMix = () => {
    if (mix.trim()) void send({ kind: "mix", text: mix.trim() });
    else setError("Say what to take from each version first.");
  };

  const viewable = options.map((o, i) => ({ option: o, index: i, picture: pictureFor(o, shownSize, shownTheme) })).filter((v) => v.option.state === "ready" && v.picture);
  const pick = confirming?.kind === "pick" ? confirming.index : null;

  return (
    <section aria-label="Versions" className={card}>
      <header className="flex items-center gap-2 bg-accent-soft px-2.5 py-[7px] text-sm text-accent-text">
        <h3 className="min-w-0 flex-1 truncate font-medium">Versions · {options.length}</h3>
        <span className="shrink-0">{stateLabel(options, state)}</span>
      </header>
      <Brief text={brief} />
      {choices.sizes.length > 1 || choices.themes.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2 px-2.5 pb-2">
          {choices.sizes.length > 1 ? (
            <SegmentedControl size="sm" aria-label="Picture size" value={shownSize ?? ""} onChange={setSize} segments={choices.sizes.map((s) => ({ value: s, label: sizeLabel(s) }))} />
          ) : null}
          {choices.themes.length > 1 ? (
            <SegmentedControl size="sm" aria-label="Picture theme" value={shownTheme ?? ""} onChange={setTheme} segments={choices.themes.map((t) => ({ value: t, label: sizeLabel(t) }))} />
          ) : null}
        </div>
      ) : null}
      <ul aria-label="Versions to compare" className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5 border-t border-border px-2.5 py-2.5">
        {options.map((o, i) => {
          const chosen = state.state === "picked" && state.run === o.run;
          const putAway = state.state === "dropped" || (state.state === "picked" && !chosen);
          const picture = pictureFor(o, shownSize, shownTheme);
          return (
            <li
              key={o.run}
              aria-label={`Version ${i + 1}`}
              aria-current={chosen || undefined}
              className={cn("flex min-w-0 flex-col gap-1.5 rounded-md", chosen && "p-1.5 ring-2 ring-accent-border", putAway && "opacity-50")}
            >
              <div className="min-w-0">
                <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-fg">
                  <span className="min-w-0 truncate">{versionTitle(i, o)}</span>
                  {chosen ? <span className="shrink-0 rounded-sm bg-accent-soft px-1 text-xs font-medium text-accent-text">Chosen</span> : null}
                  {state.state === "picked" && !chosen ? <span className="shrink-0 text-xs font-normal text-fg-subtle">Put away</span> : null}
                </p>
                {o.direction ? <p className="text-xs text-fg-muted [overflow-wrap:anywhere]">{o.direction}</p> : null}
              </div>
              {o.state === "working" ? (
                <div className={cn(quietBox, "animate-shimmer")}>
                  <Spinner size="sm" label="Being made" />
                  <span>Being made</span>
                </div>
              ) : o.state === "failed" ? (
                <div className={quietBox}>
                  <span>No version came of this one</span>
                  {o.note ? <span className="whitespace-pre-wrap text-fg-subtle [overflow-wrap:anywhere]">{o.note}</span> : null}
                </div>
              ) : picture ? (
                <PictureBox threadId={item.thread_id} picture={picture} alt={pictureAlt(i, o, picture)} label={`Open version ${i + 1} large`} onOpen={() => setLarge(i)} />
              ) : (
                <div className={quietBox}>Its helper took no pictures. Open its chat to see what it made.</div>
              )}
              {o.note && o.state !== "failed" ? (
                <p className="line-clamp-4 whitespace-pre-wrap text-xs text-fg-muted [overflow-wrap:anywhere]" title={o.note}>
                  {o.note}
                </p>
              ) : null}
              {open ? (
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-0.5">
                  <Button variant="primary" size="sm" disabled={o.state !== "ready" || busy} aria-label={`Choose this one: version ${i + 1}`} onClick={() => setConfirming({ kind: "pick", index: i })}>
                    Choose this one
                  </Button>
                  <a
                    href={href({ name: "thread", threadId: o.run })}
                    aria-label={`Open chat of version ${i + 1}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      navigate({ name: "thread", threadId: o.run });
                    }}
                    className="rounded-sm text-xs text-fg-muted hover:text-fg hover:underline focus-ring"
                  >
                    Open chat
                  </a>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {state.state === "mix_asked" ? (
        <p className="border-t border-border px-2.5 py-1.5 text-sm">
          <span className="text-fg-subtle">You asked for a mix: </span>
          <span className="whitespace-pre-wrap">{state.text}</span>
        </p>
      ) : null}
      {open ? (
        <div className="flex flex-col gap-2 border-t border-border px-2.5 py-1.5">
          {mixing ? (
            <div className="flex flex-col gap-1.5">
              <Textarea
                autoFocus
                aria-label="What to take from each version"
                placeholder="Header from version 1, spacing from version 3"
                value={mix}
                onChange={(e) => setMix(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendMix();
                  if (e.key === "Escape") setMixing(false);
                }}
              />
              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setMixing(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" loading={busy} onClick={sendMix}>
                  Send
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5">
              <button type="button" disabled={busy} onClick={() => setConfirming({ kind: "drop" })} className="rounded-sm px-1 text-sm text-fg-muted hover:text-fg focus-ring disabled:opacity-50">
                Drop all
              </button>
              <Button size="sm" aria-expanded={mixing} disabled={busy} onClick={() => setMixing(true)}>
                Mix these
              </Button>
            </div>
          )}
          {error ? (
            <p role="alert" className="text-xs text-danger-text">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={pick !== null}
        onOpenChange={(o) => !o && setConfirming(null)}
        title={`Choose version ${(pick ?? 0) + 1}?`}
        description="The other versions are put away: their copies are removed and their chats archived. The orchestrator then checks and merges this one."
        confirmLabel="Choose it"
        onConfirm={() => {
          const o = pick === null ? undefined : options[pick];
          if (o) return send({ kind: "pick", run: o.run });
        }}
      />
      <ConfirmDialog
        open={confirming?.kind === "drop"}
        onOpenChange={(o) => !o && setConfirming(null)}
        title="Drop all versions?"
        description="Their work is put away and cannot be merged afterwards."
        confirmLabel="Drop all"
        destructive
        onConfirm={() => send({ kind: "drop" })}
      />
      {large !== null ? <LargeView threadId={item.thread_id} views={viewable} at={large} onStep={setLarge} onClose={() => setLarge(null)} /> : null}
    </section>
  );
}

/** What was asked for, in a few lines; a long one opens. */
function Brief({ text }: { text: string }) {
  const [more, setMore] = useState(false);
  if (!text) return null;
  const long = text.length > 220 || text.split("\n").length > 3;
  return (
    <div className="px-2.5 py-2">
      <p className={cn("whitespace-pre-wrap text-xs text-fg-muted [overflow-wrap:anywhere]", long && !more && "line-clamp-3")}>{text}</p>
      {long ? (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="mt-0.5 rounded-sm text-xs text-accent-text hover:underline focus-ring">
          {more ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

/** One picture in a box of its own shape, at most about 360px tall; a click opens it large. */
function PictureBox({ threadId, picture, alt, label, onOpen }: { threadId: string; picture: VariantPicture; alt: string; label: string; onOpen: () => void }) {
  const loaded = useVariantPicture(threadId, picture.id);
  const shape = { aspectRatio: `${Math.max(1, picture.width)} / ${Math.max(1, picture.height)}` };
  const box = "block max-h-[360px] w-full overflow-hidden rounded-md border border-border bg-subtle";
  if (loaded.state === "loading") {
    return (
      <div role="status" aria-label="Loading the picture" style={shape} className={box}>
        <Skeleton className="size-full rounded-none" />
      </div>
    );
  }
  if (loaded.state === "error") {
    return (
      <div style={shape} className={cn(box, "flex min-h-[80px] items-center justify-center px-3 text-center text-xs text-fg-muted")}>
        The picture could not be loaded.
      </div>
    );
  }
  return (
    <button type="button" aria-label={label} title="Open large" onClick={onOpen} style={shape} className={cn(box, "cursor-zoom-in hover:border-border-strong focus-ring")}>
      <img src={loaded.src} alt={alt} className="size-full object-contain" />
    </button>
  );
}

interface View {
  option: VariantOption;
  index: number;
  picture: VariantPicture | undefined;
}

/** One version's picture at full size, with the way to the next and the one before at the same size and theme. */
function LargeView({ threadId, views, at, onStep, onClose }: { threadId: string; views: View[]; at: number; onStep: (index: number) => void; onClose: () => void }) {
  const here = Math.max(
    0,
    views.findIndex((v) => v.index === at),
  );
  const view = views[here];
  const step = (by: number) => {
    const next = views[(here + by + views.length) % views.length];
    if (next) onStep(next.index);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const by = e.key === "ArrowLeft" ? -1 : 1;
      const next = views[(here + by + views.length) % views.length];
      if (next) onStep(next.index);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [views, here, onStep]);
  if (!view?.picture) return null;
  const many = views.length > 1;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="xl"
      className="top-[5vh] max-h-[90vh] max-w-[1200px]"
      title={versionTitle(view.index, view.option)}
      description={`${sizeLabel(view.picture.size)}, ${view.picture.theme}${many ? ` · ${here + 1} of ${views.length}` : ""}`}
      footer={
        many ? (
          <>
            <IconButton label="Previous version" icon={<ChevronLeft />} size="sm" onClick={() => step(-1)} />
            <IconButton label="Next version" icon={<ChevronRight />} size="sm" onClick={() => step(1)} />
          </>
        ) : undefined
      }
    >
      <LargePicture key={view.picture.id} threadId={threadId} picture={view.picture} alt={pictureAlt(view.index, view.option, view.picture)} />
    </Dialog>
  );
}

function LargePicture({ threadId, picture, alt }: { threadId: string; picture: VariantPicture; alt: string }) {
  const loaded = useVariantPicture(threadId, picture.id);
  if (loaded.state === "loading") return <Skeleton className="h-64 w-full" />;
  if (loaded.state === "error") return <p className="py-8 text-center text-sm text-fg-muted">The picture could not be loaded.</p>;
  return (
    <div className="overflow-auto rounded-md border border-border bg-subtle">
      <img src={loaded.src} alt={alt} width={picture.width} height={picture.height} className="mx-auto block max-w-none" />
    </div>
  );
}
