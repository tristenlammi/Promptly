import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { homeApi, type Home } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { apiErrorMessage } from "@/utils/apiError";

/** The code from a card's QR: ``/home#claim=ABCD-EFGH-JKMN``. */
export function codeFromAddress(): string {
  const m = /(?:^#|&)claim=([^&]+)/.exec(window.location.hash);
  return m ? decodeURIComponent(m[1]) : "";
}

/** A separate home box, added with the code on its card. */
export function AddBoxSheet({ open, home, onClose, onAdded }: { open: boolean; home: Home | null; onClose: () => void; onAdded: (homeId: string) => void }) {
  const [code, setCode] = useState(codeFromAddress);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<{ online: boolean } | null>(null);
  useEffect(() => {
    if (open) {
      setCode(codeFromAddress());
      setProblem(null);
      setDone(null);
    }
  }, [open]);
  const claim = useMutation({
    mutationFn: () => homeApi.claim({ code, ...(home ? { home_id: home.id } : name.trim() ? { home_name: name.trim() } : {}) }),
    onSuccess: (r) => {
      setDone({ online: r.online });
      onAdded(r.home_id);
    },
    onError: (e) => setProblem(apiErrorMessage(e, "Couldn't add that box. Try again.")),
  });
  const ready = code.replace(/[^A-Za-z0-9]/g, "").length === 12;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={done ? "Box added" : "Add a home box"}
      size="sm"
      footer={
        done ? (
          <div className="hm w-full"><button type="button" className="hm-btn go wide" onClick={onClose}>Done</button></div>
        ) : (
          <div className="hm flex w-full gap-2">
            <button type="button" className="hm-btn hm-grow" onClick={onClose}>Not now</button>
            <button type="button" className="hm-btn go hm-grow" disabled={!ready || claim.isPending} onClick={() => { setProblem(null); claim.mutate(); }}>
              {claim.isPending ? "Adding…" : "Add this box"}
            </button>
          </div>
        )
      }
    >
      {done ? (
        <p className="text-[15px]">
          {done.online
            ? "It's connected. Devices it finds will show on your Home page in a moment."
            : "It's yours. It isn't online yet: plug it into power and your router, and its devices will show by themselves."}
        </p>
      ) : (
        <div className="hm hm-stack pb-2">
          <p className="hm-muted">Plug the box into power and your router first. Then type the code from its card.</p>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            Code on the card
            <input
              data-autofocus
              value={code}
              onChange={(e) => { setCode(e.target.value.toUpperCase()); setProblem(null); }}
              placeholder="ABCD-EFGH-JKMN"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              inputMode="text"
              aria-invalid={problem ? true : undefined}
              className="hm-field text-center font-mono !text-lg tracking-widest"
            />
          </label>
          {!home && (
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Name your home
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Our place" maxLength={80} className="hm-field font-normal" />
            </label>
          )}
          {home && <p className="text-xs text-[var(--text-muted)]">It will be added to {home.name}.</p>}
          {problem && <p role="alert" className="text-sm text-[var(--danger)]">{problem}</p>}
        </div>
      )}
    </Sheet>
  );
}
