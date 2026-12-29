import { useQueryClient } from "@tanstack/react-query";
import { Paperclip } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { studyApi, studyError, type Depth, type Level, type Prefs } from "@/api/study";
import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { TextInput } from "@/components/shared/Field";

import { asMaterial, MaterialDialog, Things, type Thing } from "../course/material";

/* A new subject in seconds: what, two quick questions, Start. Both can be
   left open; the course is made either way. */

const FOR: { label: string; goal: string; depth: Depth }[] = [
  { label: "I want to do it myself", goal: "To do it myself, hands on.", depth: "solid" },
  { label: "I'm curious", goal: "Out of curiosity.", depth: "overview" },
  { label: "It's for school or work", goal: "For school or work.", depth: "solid" },
];
const KNOW: { label: string; prior: string }[] = [
  { label: "Nothing yet", prior: "Nothing yet. Start at the very beginning." },
  { label: "Bits of it", prior: "Bits of it. The basics may be shaky." },
  { label: "Quite a lot", prior: "Quite a lot. Skip the basics." },
];
const WHO: { label: string; level: Level }[] = [
  { label: "A child", level: "child" },
  { label: "A teenager", level: "teen" },
  { label: "An adult", level: "adult" },
];

export function NewSubject({ open, onClose, title: first, about, prefs }: { open: boolean; onClose: () => void; title: string; about?: string; prefs?: Prefs }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState(first);
  const [why, setWhy] = useState<(typeof FOR)[number] | null>(null);
  const [know, setKnow] = useState<(typeof KNOW)[number] | null>(null);
  const [level, setLevel] = useState<Level | null>(null);
  const [things, setThings] = useState<Thing[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setTitle(first);
    setWhy(null);
    setKnow(null);
    setLevel(null);
    setThings([]);
    setError(null);
  }, [open, first]);

  const askWho = prefs?.ask_level && !prefs.level_locked;
  const start = async () => {
    if (busy || title.trim().length < 2) return;
    setBusy(true);
    setError(null);
    try {
      if (level && askWho) await studyApi.setPrefs({ level });
      const s = await studyApi.create({ title: title.trim(), goal: why?.goal ?? "", prior: know?.prior ?? "", depth: why?.depth ?? "solid", ...(level ? { level } : {}), about: about ?? "", ...asMaterial(things) });
      void qc.invalidateQueries({ queryKey: ["study"] });
      onClose();
      navigate(`/study/${s.id}`);
    } catch (e) {
      setError(studyError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        label="A new subject"
        footer={
          <Button variant="primary" size="lg" block onClick={() => void start()} loading={busy} disabled={title.trim().length < 2} data-testid="study-create">
            Start
          </Button>
        }
      >
        <form
          className="grid gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <label className="grid gap-1.5">
            <span className="text-[15px] text-[var(--text-muted)]">You want to learn</span>
            <TextInput value={title} onChange={(e) => setTitle(e.target.value.slice(0, 200))} placeholder="How tides work" className="!h-12 !text-[19px] font-semibold" data-testid="study-title" />
          </label>
          <Question label="What's it for?">
            {FOR.map((x) => (
              <Chip key={x.label} active={why === x} onClick={() => setWhy(why === x ? null : x)}>
                {x.label}
              </Chip>
            ))}
          </Question>
          <Question label="How much do you know already?">
            {KNOW.map((x) => (
              <Chip key={x.label} active={know === x} onClick={() => setKnow(know === x ? null : x)}>
                {x.label}
              </Chip>
            ))}
          </Question>
          {askWho && (
            <Question label="Who is learning?">
              {WHO.map((x) => (
                <Chip key={x.label} active={level === x.level} onClick={() => setLevel(x.level)}>
                  {x.label}
                </Chip>
              ))}
            </Question>
          )}
          <div className="grid gap-1">
            <Things things={things} onChange={setThings} />
            <Button variant="ghost" className="justify-self-start !px-2" leftIcon={<Paperclip className="h-4 w-4" />} onClick={() => setAdding(true)} type="button">
              {things.length ? "Add something else" : "Teach from a file, a page or a link"}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-[15px]">
              {error}
            </p>
          )}
        </form>
      </Dialog>
      <MaterialDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdd={(t) => {
          setThings((was) => [...was, ...t.filter((x) => !was.some((w) => w.id === x.id))]);
          setAdding(false);
        }}
      />
    </>
  );
}

function Question({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid gap-2.5">
      <p className="font-semibold">{label}</p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
