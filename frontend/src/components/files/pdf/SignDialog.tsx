import { useEffect, useRef, useState } from "react";
import { Eraser, ImageUp, Loader2, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { pdfApi, type Signature } from "@/api/pdf";
import { Button } from "@/components/shared/Button";
import { Modal } from "@/components/shared/Modal";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

const KEY = ["pdf-signatures"];
export const useSignatures = (on: boolean) => useQuery({ queryKey: KEY, queryFn: pdfApi.signatures, enabled: on, staleTime: 300_000 });

type How = "draw" | "type" | "picture";
const HANDS = ['"Segoe Script", "Snell Roundhand", "Dancing Script", cursive', '"Brush Script MT", "Savoye LET", cursive', '"Ink Free", "Bradley Hand", "Noteworthy", cursive'];
const INKS = ["#1a1a19", "#1b3f94"];

/** Make a signature once: draw it, type it, or take a photo of one on paper.
 *  It is kept for the next time, for its owner only. */
export function SignDialog({ open, name, onClose, onUse }: { open: boolean; name: string; onClose: () => void; onUse: (s: Signature) => void }) {
  const qc = useQueryClient();
  const [how, setHow] = useState<How>("draw");
  const [ink, setInk] = useState(INKS[0]);
  const [typed, setTyped] = useState(name);
  const [hand, setHand] = useState(0);
  const [strokes, setStrokes] = useState<number[][]>([]);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (open) setStrokes([]);
  }, [open]);

  const keep = useMutation({
    mutationFn: pdfApi.keepSignature,
    onSuccess: (s) => {
      qc.setQueryData<Signature[]>(KEY, (had) => [s, ...(had ?? [])]);
      onUse(s);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't keep that signature.")),
  });

  useEffect(() => {
    const el = canvas.current;
    if (!el || how !== "draw") return;
    const k = 2;
    const { width, height } = el.getBoundingClientRect();
    if (el.width !== Math.round(width * k)) [el.width, el.height] = [Math.round(width * k), Math.round(height * k)];
    const c = el.getContext("2d");
    if (!c) return;
    c.setTransform(k, 0, 0, k, 0, 0);
    c.clearRect(0, 0, width, height);
    drawStrokes(c, strokes, ink);
  }, [strokes, ink, how, open]);

  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }) => [ev.clientX - r.left, ev.clientY - r.top];
    let path = at(e);
    setStrokes((s) => [...s, path]);
    const move = (ev: PointerEvent) => {
      for (const p of ev.getCoalescedEvents?.() ?? [ev]) path = [...path, ...at(p)];
      setStrokes((s) => [...s.slice(0, -1), path]);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const use = () => {
    const out = document.createElement("canvas");
    const c = out.getContext("2d");
    if (!c) return;
    if (how === "draw") {
      const { width, height } = canvas.current!.getBoundingClientRect();
      const k = 1200 / width;
      [out.width, out.height] = [1200, Math.round(height * k)];
      c.scale(k, k);
      drawStrokes(c, strokes, ink);
    } else {
      const font = `160px ${HANDS[hand]}`;
      c.font = font;
      [out.width, out.height] = [Math.min(2400, Math.ceil(c.measureText(typed).width) + 160), 360];
      c.font = font;
      c.fillStyle = ink;
      c.textBaseline = "middle";
      c.fillText(typed, 80, 180, out.width - 160);
    }
    out.toBlob((b) => b && keep.mutate(b), "image/png");
  };

  const ready = how === "draw" ? strokes.length > 0 : how === "type" && !!typed.trim();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Your signature"
      description="It is kept in your account, for you only, so next time it is one click."
      widthClass="max-w-xl"
      footer={
        <div className="flex w-full items-center gap-2">
          {how !== "picture" && INKS.map((c, i) => (
            <button key={c} type="button" aria-label={i ? "Blue ink" : "Black ink"} aria-pressed={ink === c} onClick={() => setInk(c)} className={cn("h-7 w-7 rounded-full border-2 transition", ink === c ? "border-[var(--highlight)]" : "border-transparent")}>
              <span className="m-auto block h-4 w-4 rounded-full" style={{ background: c }} />
            </button>
          ))}
          <span className="flex-1" />
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {how !== "picture" && <Button variant="primary" onClick={use} disabled={!ready || keep.isPending}>{keep.isPending ? "Keeping it…" : "Use it"}</Button>}
        </div>
      }
    >
      <div role="tablist" aria-label="How" className="mb-3 inline-flex rounded-lg bg-[var(--surface-2)] p-0.5">
        {([["draw", "Draw"], ["type", "Type"], ["picture", "Photo"]] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={how === k} onClick={() => setHow(k)} className={cn("rounded-md px-4 py-1.5 text-sm transition", how === k ? "bg-[var(--surface)] font-medium shadow-sm" : "text-[var(--text-muted)] hover:text-[var(--text)]")}>
            {label}
          </button>
        ))}
      </div>
      {how === "draw" && (
        <div className="relative">
          <canvas ref={canvas} aria-label="Draw your signature here" className="h-48 w-full touch-none cursor-crosshair rounded-xl border border-[var(--border)] bg-white" onPointerDown={draw} />
          <span className="pointer-events-none absolute inset-x-8 bottom-10 border-b border-dashed border-black/20" />
          {!strokes.length && <span className="pointer-events-none absolute inset-x-0 bottom-4 text-center text-xs text-black/45">Sign on the line, with a mouse, a finger or a pen</span>}
          {strokes.length > 0 && (
            <button type="button" className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-black/60 hover:bg-black/5" onClick={() => setStrokes([])}>
              <Eraser className="h-3.5 w-3.5" /> Start again
            </button>
          )}
        </div>
      )}
      {how === "type" && (
        <>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={60} aria-label="Your name" placeholder="Your name" className="mb-3 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
          <div className="grid gap-2 sm:grid-cols-3">
            {HANDS.map((f, i) => (
              <button key={f} type="button" aria-label={`Hand ${i + 1}`} aria-pressed={hand === i} onClick={() => setHand(i)} className={cn("h-24 overflow-hidden rounded-xl border-2 bg-white px-2 text-2xl transition", hand === i ? "border-[var(--highlight)]" : "border-[var(--border)]")} style={{ fontFamily: f, color: ink }}>
                {typed || "Your name"}
              </button>
            ))}
          </div>
        </>
      )}
      {how === "picture" && (
        <button type="button" onClick={() => file.current?.click()} disabled={keep.isPending} className="flex h-48 w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--border)] text-sm text-[var(--text-muted)] transition hover:border-[var(--highlight)] hover:text-[var(--text)]">
          {keep.isPending ? <Loader2 className="h-6 w-6 animate-spin" /> : <ImageUp className="h-6 w-6" />}
          Sign on white paper and take a photo
          <span className="text-xs">The paper is taken away, only the ink stays.</span>
        </button>
      )}
      <input ref={file} type="file" accept="image/*" className="hidden" aria-label="A photo of your signature" onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) keep.mutate(f);
      }} />
    </Modal>
  );
}

function drawStrokes(c: CanvasRenderingContext2D, strokes: number[][], ink: string) {
  c.strokeStyle = c.fillStyle = ink;
  c.lineCap = c.lineJoin = "round";
  for (const s of strokes) {
    if (s.length === 2) {
      c.beginPath();
      c.arc(s[0], s[1], 1.6, 0, 7);
      c.fill();
      continue;
    }
    // A pen is thinner where it goes faster.
    let w = 2.6;
    for (let i = 2; i + 1 < s.length; i += 2) {
      const [x0, y0, x1, y1] = [s[i - 2], s[i - 1], s[i], s[i + 1]];
      const speed = Math.hypot(x1 - x0, y1 - y0);
      w += (Math.max(1.4, 3.4 - speed * 0.12) - w) * 0.25;
      const [px, py] = i >= 4 ? [(s[i - 4] + x0) / 2, (s[i - 3] + y0) / 2] : [x0, y0];
      c.lineWidth = w;
      c.beginPath();
      c.moveTo(px, py);
      c.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      if (i + 3 >= s.length) c.lineTo(x1, y1);
      c.stroke();
    }
  }
}

/** The signatures someone keeps, to choose from. */
export function SignaturePicker({ onUse, onNew }: { onUse: (s: Signature) => void; onNew: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useSignatures(true);
  const forget = useMutation({
    mutationFn: pdfApi.forgetSignature,
    onSuccess: (_, id) => qc.setQueryData<Signature[]>(KEY, (had) => had?.filter((s) => s.id !== id)),
  });
  return (
    <div className="w-64 p-1.5">
      {isLoading && <Loader2 className="mx-auto my-6 h-5 w-5 animate-spin opacity-60" />}
      {data?.map((s) => (
        <div key={s.id} className="group relative">
          <button type="button" aria-label="Use this signature" onClick={() => onUse(s)} className="mb-1 flex h-20 w-full items-center justify-center rounded-lg bg-white p-2 ring-1 ring-black/10 transition hover:ring-2 hover:ring-[var(--highlight)]">
            <img src={s.picture} alt="" className="max-h-full max-w-full" />
          </button>
          <button type="button" aria-label="Delete this signature" title="Delete" onClick={() => forget.mutate(s.id)} className="touch-reveal absolute right-1 top-1 rounded-md p-1 text-black/50 opacity-0 transition hover:bg-black/5 hover:text-black group-hover:opacity-100 focus-visible:opacity-100">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <button type="button" onClick={onNew} className="w-full rounded-lg px-3 py-2 text-left text-sm transition hover:bg-[var(--hover)]">New signature…</button>
    </div>
  );
}
