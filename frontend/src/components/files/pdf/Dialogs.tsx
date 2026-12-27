import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/shared/Button";
import { Modal } from "@/components/shared/Modal";
import { cn } from "@/utils/cn";

import { splitAt } from "./model";

export const sizeOf = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

const input = "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm";

/** How small the PDF gets, before deciding. */
export function ShrinkDialog({ size, onSize, onClose, onChoose }: { size: number; onSize: (level: "light" | "strong") => Promise<number>; onClose: () => void; onChoose: (level: "light" | "strong") => void }) {
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  const [level, setLevel] = useState<"light" | "strong">("light");
  const ask = useRef(onSize);
  useEffect(() => {
    let off = false;
    void (async () => {
      for (const l of ["light", "strong"] as const) {
        const n = await ask.current(l).catch(() => null);
        if (off) return;
        setSizes((had) => ({ ...had, [l]: n }));
      }
    })();
    return () => {
      off = true;
    };
  }, []);
  const better = (sizes[level] ?? Infinity) < size * 0.97;
  return (
    <Modal open onClose={onClose} title="Make the file smaller" description={`Now ${sizeOf(size)}. Words stay sharp; only pictures lose detail.`} widthClass="max-w-md" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!better} onClick={() => onChoose(level)}>Make it smaller</Button></>}>
      <div role="radiogroup" aria-label="How much" className="space-y-2">
        {([["light", "A little", "Good on screens and on paper"], ["strong", "A lot", "For sending; pictures get softer"]] as const).map(([k, name, about]) => (
          <button key={k} type="button" role="radio" aria-checked={level === k} onClick={() => setLevel(k)} className={cn("flex w-full items-center gap-3 rounded-xl border-2 px-4 py-3 text-left transition", level === k ? "border-[var(--highlight)]" : "border-[var(--border)] hover:bg-[var(--hover)]")}>
            <span className="flex-1"><b className="block text-sm font-medium">{name}</b><span className="text-xs text-[var(--text-muted)]">{about}</span></span>
            <span className="text-sm tabular-nums">
              {k in sizes ? (sizes[k] === null ? "—" : sizes[k]! < size * 0.97 ? sizeOf(sizes[k]!) : "No smaller") : <Loader2 className="h-4 w-4 animate-spin opacity-50" />}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function PasswordDialog({ onClose, onChoose }: { onClose: () => void; onChoose: (password: string) => void }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const wrong = !!b && a !== b;
  return (
    <Modal open onClose={onClose} title="A copy with a password" description="Whoever opens the copy has to type it. Promptly doesn't keep the password, so nobody can open the copy without it." widthClass="max-w-md">
      <form onSubmit={(e) => { e.preventDefault(); if (a && a === b) onChoose(a); }} className="space-y-3">
        <input type="password" autoFocus data-autofocus autoComplete="new-password" maxLength={120} value={a} onChange={(e) => setA(e.target.value)} aria-label="Password" placeholder="Password" className={input} />
        <input type="password" autoComplete="new-password" maxLength={120} value={b} onChange={(e) => setB(e.target.value)} aria-label="Password once more" placeholder="Once more" className={input} aria-invalid={wrong} />
        <p className="h-4 text-xs text-[var(--danger)]" role="status">{wrong && b.length >= a.length ? "These two are not the same." : ""}</p>
        <div className="flex justify-end gap-2"><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={!a || a !== b}>Save the copy</Button></div>
      </form>
    </Modal>
  );
}

export function SplitDialog({ count, onClose, onChoose }: { count: number; onClose: () => void; onChoose: (parts: number[][]) => void }) {
  const [how, setHow] = useState<"every" | "starts">("every");
  const [every, setEvery] = useState("1");
  const [starts, setStarts] = useState("");
  const parts = splitAt(count, how === "every" ? { every: Number(every) } : { starts });
  const row = "flex items-center gap-3 rounded-xl border-2 px-4 py-3 text-sm transition";
  const small = "rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm";
  const many = parts.length > 100;
  return (
    <Modal open onClose={onClose} title="Split into several PDFs" description="This PDF stays as it is; the parts are saved next to it." widthClass="max-w-md" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={parts.length < 2 || many} onClick={() => onChoose(parts)}>{parts.length < 2 ? "Split" : `Make ${parts.length} PDFs`}</Button></>}>
      <div className="space-y-2">
        <label className={cn(row, how === "every" ? "border-[var(--highlight)]" : "border-[var(--border)]")}>
          <input type="radio" name="how" checked={how === "every"} onChange={() => setHow("every")} /> A new PDF every
          <input type="number" min={1} max={count} value={every} aria-label="Pages in each" onFocus={() => setHow("every")} onChange={(e) => setEvery(e.target.value)} className={cn(small, "w-16")} /> {Number(every) === 1 ? "page" : "pages"}
        </label>
        <label className={cn(row, how === "starts" ? "border-[var(--highlight)]" : "border-[var(--border)]")}>
          <input type="radio" name="how" checked={how === "starts"} onChange={() => setHow("starts")} /> A new one starts at page
          <input value={starts} aria-label="Pages where a new one starts" placeholder="3, 8" onFocus={() => setHow("starts")} onChange={(e) => setStarts(e.target.value)} className={cn(small, "min-w-0 flex-1")} />
        </label>
        {many && <p className="text-xs text-[var(--danger)]">That would be {parts.length} files. A hundred at once is the most.</p>}
      </div>
    </Modal>
  );
}

/** Before black boxes are saved. */
export function BlackDialog({ canOver, onClose, onChoose }: { canOver: boolean; onClose: () => void; onChoose: (how: "new" | "over") => void }) {
  return (
    <Modal
      open
      onClose={onClose}
      title="Black out for good?"
      widthClass="max-w-md"
      footer={
        <>
          {canOver && <Button variant="secondary" onClick={() => onChoose("over")}>Save over this PDF</Button>}
          <Button variant="primary" onClick={() => onChoose("new")}>Save as a new PDF</Button>
        </>
      }
    >
      <p className="text-sm">What is under the black boxes is taken out of the PDF, not just covered. It can't be read or copied by anyone who gets it.</p>
      {canOver && <p className="mt-2 text-sm text-[var(--text-muted)]">If you save over this PDF, its version history still has the words. A new PDF has none.</p>}
    </Modal>
  );
}

/** For a PDF that is locked. */
export function Unlock({ wrong, onTry }: { wrong: boolean; onTry: (password: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (value) onTry(value); }} className="m-auto w-72 space-y-3 rounded-2xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-xl">
      <h2 className="text-sm font-medium">This PDF has a password</h2>
      <input type="password" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Password of the PDF" className={input} />
      {wrong && <p role="alert" className="text-xs text-[var(--danger)]">That isn't it. Try again.</p>}
      <Button variant="primary" type="submit" className="w-full" disabled={!value}>Open</Button>
    </form>
  );
}
