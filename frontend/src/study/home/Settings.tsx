import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { studyApi, studyError, type Level, type Prefs } from "@/api/study";
import { familyApi, type Family } from "@/api/studySheets";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";

/* Who is learning, a reminder if they want one, and letting somebody at home
   see how it goes. All of it theirs to switch. */

export function StudySettings({ open, onClose, prefs }: { open: boolean; onClose: () => void; prefs: Prefs }) {
  const qc = useQueryClient();
  const save = async (body: Parameters<typeof studyApi.setPrefs>[0]) => {
    try {
      const got = await studyApi.setPrefs(body);
      qc.setQueryData(["study", "prefs"], got);
      void qc.invalidateQueries({ queryKey: ["study", "subjects"] });
    } catch (e) {
      toast.error(studyError(e).message);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="How you study"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="grid gap-7">
        <div className="grid gap-2.5">
          <p className="font-semibold">Who is learning?</p>
          {prefs.level_locked ? (
            <p className="text-[var(--text-muted)]">{prefs.level === "child" ? "A child" : prefs.level === "teen" ? "A teenager" : "An adult"}. This was set for you.</p>
          ) : (
            <Segmented<Level>
              className="w-full"
              label="Who is learning?"
              value={prefs.level}
              onChange={(level) => void save({ level })}
              options={[
                { value: "child", label: "A child" },
                { value: "teen", label: "A teenager" },
                { value: "adult", label: "An adult" },
              ]}
            />
          )}
        </div>
        <div>
          <ToggleRow title="Remind me" detail="Once a day at most, and only when something is waiting." checked={prefs.remind.on} onChange={(on) => void save({ remind: { ...prefs.remind, on } })} />
          {prefs.remind.on && (
            <label className="study-in flex items-center justify-between gap-3 px-3 pt-1">
              <span>At</span>
              <TextInput type="time" className="!w-auto" value={prefs.remind.time} onChange={(e) => e.target.value && void save({ remind: { on: true, time: e.target.value } })} />
            </label>
          )}
        </div>
        <AtHome open={open} />
      </div>
    </Dialog>
  );
}

/** Letting somebody at home see one line a week. Off until switched on, and
 *  exactly what they see stands right here. */
function AtHome({ open }: { open: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["study", "family"], queryFn: familyApi.get, enabled: open });
  const [now, setNow] = useState<Family | null>(null);
  useEffect(() => setNow(q.data ?? null), [q.data]);
  if (!now?.can.length) return null;
  const turn = async (id: string, on: boolean) => {
    const ids = on ? [...now.shared_with, id] : now.shared_with.filter((x) => x !== id);
    setNow({ ...now, shared_with: ids });
    try {
      qc.setQueryData(["study", "family"], await familyApi.set(ids));
    } catch (e) {
      setNow(q.data ?? null);
      toast.error(studyError(e).message);
    }
  };
  return (
    <div className="grid gap-2.5" data-testid="study-at-home">
      <p className="font-semibold">Let somebody at home see how it goes</p>
      <p className="text-[15px] text-[var(--text-muted)]">They get one line a week: what you learned and what's still tricky. Never your answers. You can switch it off whenever you like.</p>
      <div>
        {now.can.map((p) => (
          <ToggleRow key={p.id} title={p.name} checked={now.shared_with.includes(p.id)} onChange={(on) => void turn(p.id, on)} />
        ))}
      </div>
      <div className="rounded-2xl bg-[var(--surface-1)] px-4 py-3">
        <p className="text-sm text-[var(--text-muted)]">{now.shared_with.length ? "This is all they see:" : "This is all they would see:"}</p>
        <p className="mt-0.5">{now.line || "Nothing yet this week."}</p>
      </div>
    </div>
  );
}
