import { useEffect, useState } from "react";

import type { RoomUser } from "@/api/rooms";
import { studyApi, studyError, type SubjectFull } from "@/api/study";
import { PeoplePicker } from "@/components/people/PeoplePicker";
import { ShareDialog } from "@/components/shared/ShareDialog";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";

/** Give somebody here their own copy of the plan. Nothing of the giver's goes
 *  with it, and neither sees the other's afterwards. */
export function Give({ open, onClose, s }: { open: boolean; onClose: () => void; s: SubjectFull }) {
  const me = useAuthStore((x) => x.user?.id ?? "");
  const [picked, setPicked] = useState<RoomUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setPicked([]);
    setError(null);
  }, [open]);
  const give = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await studyApi.share(s.id, picked.map((u) => u.id));
      if (out.given.length) toast.success(out.given.length === 1 ? `${out.given[0].name} has it now.` : `${out.given.length} people have it now.`);
      if (out.skipped.length) setError(out.skipped.map((x) => `${x.name || "Someone"}: ${x.reason}`).join(" "));
      else onClose();
    } catch (e) {
      setError(studyError(e).message);
    } finally {
      setBusy(false);
    }
  };
  const own = s.sources.filter((x) => x.kind !== "web").length;
  return (
    <ShareDialog
      open={open}
      onClose={onClose}
      what={s.title}
      note={`They get a copy of the plan and start fresh. Nothing of yours goes with it: not how it went, not your answers.${own ? " What the lessons took from your own files goes along; the files stay yours." : ""}`}
      people={[]}
      add={<PeoplePicker selected={picked} exclude={[me]} onChange={(n) => setPicked(n.slice(0, 10))} />}
      onShare={picked.length ? () => void give() : undefined}
      sharing={busy}
      error={error}
    />
  );
}
