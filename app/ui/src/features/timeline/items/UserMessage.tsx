import { AtSign, BellRing, Copy, FileText, Globe, MousePointerClick, Pencil, SquareTerminal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { IconButton } from "@/components/ui";
import { pageNames } from "@/features/browser/chat/page";
import { APP_NOTE, isBrowserChat, PAGE_BLOCK } from "@/lib/browserChat";
import { EditResendDialog } from "@/features/fork";
import { useProvider, useRunningTurn, useThread, useTurn } from "@/stores";
import type { InputPart, Item } from "@/protocol";
import { copyText, revealFile } from "../model/actions";
import { RowActions } from "../parts/RowShell";
import { AttachmentThumb } from "./AttachmentThumb";

type Kind = Extract<Item["kind"], { type: "user_message" }>;

/** The text of a message as it was typed, mentions as @path. */
export function userMessageText(parts: readonly InputPart[]): string {
  let out = "";
  for (const p of parts) {
    if (p.type === "text" && (p.text.startsWith(PAGE_BLOCK) || p.text.startsWith(APP_NOTE))) continue;
    const piece = p.type === "text" ? p.text : p.type === "mention" ? `@${p.path}` : "";
    if (!piece) continue;
    // The text around a mention carries its own spaces; none is added where one is there.
    if (out && !/\s$/.test(out) && !/^\s/.test(piece)) out += " ";
    out += piece;
  }
  return out;
}

const PICKED = "[Element picked in the preview of the running app: ";
const TERMINAL = "[Terminal output from the ";
/** Where the next block the app added starts in `text`, from `from` on, or -1. */
function nextBlock(text: string, from: number): number {
  const a = text.indexOf(PICKED, from);
  const b = text.indexOf(TERMINAL, from);
  return a < 0 ? b : b < 0 ? a : Math.min(a, b);
}

/**
 * The message's text in pieces: what the person wrote, and each element they picked in the
 * preview (sent as a block of text for the agent, shown here folded to one line).
 */
export function messagePieces(parts: readonly InputPart[]): { picked: boolean; text: string; mention?: string }[] {
  const out: { picked: boolean; text: string; mention?: string }[] = [];
  for (const p of parts) {
    // What the app put in whole: a page's words may hold anything, also the other marks.
    if (p.type === "text" && (p.text.startsWith(PAGE_BLOCK) || p.text.startsWith(APP_NOTE))) {
      out.push({ picked: true, text: p.text });
      continue;
    }
    // A mention stays where it was typed, in the middle of the sentence.
    if (p.type === "mention") out.push({ picked: false, text: `@${p.path}`, mention: p.path });
    if (p.type !== "text") continue;
    let rest = p.text;
    let at = nextBlock(rest, 0);
    while (at >= 0) {
      if (rest.slice(0, at).trim()) out.push({ picked: false, text: rest.slice(0, at).trimEnd() });
      rest = rest.slice(at);
      const next = nextBlock(rest, 1);
      out.push({ picked: true, text: (next >= 0 ? rest.slice(0, next) : rest).trimEnd() });
      rest = next >= 0 ? rest.slice(next) : "";
      at = nextBlock(rest, 0);
    }
    if (rest.trim()) out.push({ picked: false, text: rest });
  }
  return out;
}

function PickedBlock({ text }: { text: string }) {
  if (text.startsWith(TERMINAL)) return <TerminalBlock text={text} />;
  if (text.startsWith(PAGE_BLOCK)) return <AppBlock icon={<Globe />} title="With the page" name={pageNames(text)} text={text} />;
  if (text.startsWith(APP_NOTE)) return <AppBlock icon={<BellRing />} title="From the browser" name={text.slice(text.indexOf("\n") + 1).split("\n")[0] ?? ""} text={text} />;
  const selector = /^Selector: (.*)$/m.exec(text)?.[1] ?? "element";
  return (
    <details className="mt-1.5 rounded-md border border-accent-border bg-accent-soft text-xs">
      <summary className="flex cursor-pointer items-center gap-1.5 px-2 py-1 text-fg-muted focus-ring">
        <MousePointerClick className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0">Picked element</span>
        <span className="min-w-0 truncate font-mono text-2xs text-fg-subtle">{selector}</span>
      </summary>
      <pre className="whitespace-pre-wrap break-words border-t border-accent-border px-2 py-1.5 font-mono text-2xs text-fg-muted">{text}</pre>
    </details>
  );
}

/** What the app itself sent along: folded to one line. */
function AppBlock({ icon, title, name, text }: { icon: ReactNode; title: string; name: string; text: string }) {
  return (
    <details className="mt-1.5 rounded-md border border-accent-border bg-accent-soft text-xs">
      <summary className="flex cursor-pointer items-center gap-1.5 px-2 py-1 text-fg-muted focus-ring [&_svg]:size-3.5 [&_svg]:shrink-0">
        {icon}
        <span className="shrink-0">{title}</span>
        <span className="min-w-0 truncate text-2xs text-fg-subtle">{name}</span>
      </summary>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-accent-border px-2 py-1.5 font-mono text-2xs text-fg-muted">{text}</pre>
    </details>
  );
}

/** A piece of terminal output sent with the message: folded to one line, its last line shown. */
function TerminalBlock({ text }: { text: string }) {
  const at = text.indexOf("\n");
  const body = at < 0 ? "" : text.slice(at + 1);
  const lines = body ? body.split("\n") : [];
  const tab = /from the "([^"]*)" tab/.exec(text)?.[1] ?? "terminal";
  return (
    <details className="mt-1.5 rounded-md border border-accent-border bg-accent-soft text-xs">
      <summary className="flex cursor-pointer items-center gap-1.5 px-2 py-1 text-fg-muted focus-ring">
        <SquareTerminal className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0">
          Terminal output · {tab} · {lines.length} {lines.length === 1 ? "line" : "lines"}
        </span>
        <span className="min-w-0 truncate font-mono text-2xs text-fg-subtle">{lines.at(-1) ?? ""}</span>
      </summary>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-accent-border px-2 py-1.5 font-mono text-2xs text-fg-muted">{body}</pre>
    </details>
  );
}

/** What the person sent: text, mentioned files and attached documents as chips, pictures as tiles. */
export function UserMessage({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const [editing, setEditing] = useState(false);
  const turn = useTurn(item.thread_id, item.turn_id);
  const thread = useThread(item.thread_id);
  const provider = useProvider(thread?.provider_id);
  const busy = useRunningTurn(item.thread_id) !== undefined;
  const pieces = messagePieces(k.parts);
  // What the person wrote, mentions in their places; picked elements follow as folded blocks.
  const written = pieces.filter((p) => !p.picked);
  const images = k.parts.filter((p): p is Extract<InputPart, { type: "image" }> => p.type === "image");
  const files = k.parts.filter((p): p is Extract<InputPart, { type: "file" }> => p.type === "file");
  // Not the person's: what the app told the agent by itself.
  if (pieces.length > 0 && pieces.every((p) => p.text.startsWith(APP_NOTE)))
    return (
      <div className="max-w-full">
        {pieces.map((p, i) => (
          <PickedBlock key={i} text={p.text} />
        ))}
      </div>
    );
  return (
    <div className="group/row relative flex justify-end pl-10">
      <div className="min-w-0 max-w-[85%] rounded-xl bg-accent-soft px-3.5 py-2.5 text-base text-fg">
        {written.length ? (
          <p className="whitespace-pre-wrap break-words">
            {written.map((p, i) =>
              p.mention ? (
                <button
                  key={i}
                  type="button"
                  onClick={() => revealFile({ threadId: item.thread_id, path: p.mention! })}
                  className="mx-px inline-flex max-w-full items-center gap-0.5 rounded-md border border-accent-border bg-accent-soft px-1 align-baseline font-mono text-xs text-accent-text hover:underline focus-ring"
                  title={`Open ${p.mention}`}
                >
                  <AtSign className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{p.mention}</span>
                </button>
              ) : (
                <span key={i}>{p.text}</span>
              ),
            )}
          </p>
        ) : null}
        {pieces.map((p, i) => (p.picked ? <PickedBlock key={i} text={p.text} /> : null))}
        {images.length || files.length ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {files.map((f) => (
              <span
                key={f.path}
                className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-border bg-surface px-1.5 text-xs text-fg-muted"
                title={`Attached file: ${f.name}`}
              >
                <FileText className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{f.name}</span>
              </span>
            ))}
            {images.map((img) => (
              <AttachmentThumb key={img.path} threadId={item.thread_id} path={img.path} />
            ))}
          </div>
        ) : null}
      </div>
      <RowActions className="right-auto left-0">
        <IconButton size="xs" label="Copy message" icon={<Copy />} onClick={() => void copyText(userMessageText(k.parts), "Message copied")} />
        {turn && !busy && !isBrowserChat(thread) ? <IconButton size="xs" label="Edit and resend" icon={<Pencil />} onClick={() => setEditing(true)} /> : null}
      </RowActions>
      {turn && editing ? (
        <EditResendDialog
          threadId={item.thread_id}
          turn={turn}
          parts={k.parts}
          remembers={!!provider?.capabilities.fork}
          open={editing}
          onOpenChange={setEditing}
        />
      ) : null}
    </div>
  );
}
