import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type CSSProperties } from "react";

import type { RoomUser } from "@/api/rooms";
import { PeoplePicker } from "@/components/people/PeoplePicker";
import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { Toggle } from "@/components/shared/Toggle";
import { nowISO } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";

import { habitsApi, type CanFollow } from "./api";
import { HabitCircle } from "./Circle";
import { HabitForm, Reminders } from "./HabitForm";
import { FOLLOW, sayIt } from "./press";
import { fieldsOf, understand } from "./say";
import type { Habit, HabitsData, HabitType } from "./types";
import { useAtHome, type HabitTools } from "./useHabits";
import { blankHabit, clock, describeHabit } from "./util";

const IDEAS = ["Floss before bed", "Walk 10 minutes after lunch", "Gym three times a week", "Ring Mum each week"];

/** A new habit in one line: the circle shows what was understood as you type.
 *  Everything else is one tap away, in the same form as changing one. */
export function NewHabit({ open, onClose, onAdded, item, own, tools }: { open: boolean; onClose: () => void; onAdded: (id: string) => void; item: ItemHandle<HabitsData>; own: boolean; tools: HabitTools }) {
  const [text, setText] = useState("");
  /** What was set by hand; it wins over what the line says. */
  const [byHand, setByHand] = useState<Partial<Habit>>({});
  const [more, setMore] = useState(false);
  const [auto, setAuto] = useState(true);
  const [who, setWho] = useState<"me" | "us">("me");
  const atHome = useAtHome();
  const [people, setPeople] = useState<RoomUser[]>([]);
  useEffect(() => {
    if (!open) return;
    setText("");
    setByHand({});
    setMore(false);
    setAuto(true);
    setWho("me");
    setPeople([]);
  }, [open]);
  const can = useQuery({ queryKey: ["habits", "follow"], queryFn: habitsApi.follow, enabled: open && own, staleTime: 60_000 }).data;

  const said = useMemo(() => understand(text), [text]);
  const rule = said.follows && (byHand.type ?? said.type) !== "avoid" ? said.follows : null;
  const offer = rule ? can?.[rule] : undefined;
  const follows = rule && offer && auto ? rule : null;
  const h = useMemo(() => {
    const fields: Partial<Habit> = { ...fieldsOf(said), ...(follows && offer ? goalOf(offer, said.type, said.target, said.unit) : {}), ...byHand };
    return blankHabit(item.data, { ...fields, name: (fields.name ?? "").trim(), source: follows ? { rule: follows } : null }, "");
  }, [said, byHand, follows, offer, item.data]);
  const ready = !!text.trim() && !!h.name;

  const add = () => {
    if (!ready) return;
    const fresh = { ...h, created_at: nowISO() };
    item.update((d) => {
      // A replay on newer data may find its id taken by one made elsewhere.
      if (!d.habits.some((x) => x.id === fresh.id)) d.habits.push(structuredClone(fresh));
      d.settings.onboarded = true;
    });
    onClose();
    onAdded(fresh.id);
    sayIt(`${fresh.name} is in. Tap its circle when it's done.`, () =>
      item.update((d) => {
        d.habits = d.habits.filter((x) => x.id !== fresh.id);
      }),
    );
    const ask = who === "us" ? people.map((p) => p.id) : [];
    if (follows || ask.length)
      void tools.away(async () => {
        if (follows) await habitsApi.fill(item.fileId, fresh.id);
        if (ask.length) await habitsApi.invite(item.fileId, fresh.id, ask);
      });
  };

  const c = { id: h.id, name: h.name, emoji: "", icon: h.icon, color: h.color, type: h.type, target: h.target, unit: h.unit, done: false, value: 0 };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New habit"
      widthClass="max-w-[460px]"
      footer={
        <>
          {ready && (
            <Button variant="ghost" className="mr-auto" onClick={() => setMore((m) => !m)}>
              {more ? "Less" : "Change more"}
            </Button>
          )}
          <Button variant="primary" disabled={!ready || (who === "us" && !people.length)} onClick={add}>
            Add
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <TextInput data-autofocus value={text} maxLength={160} onChange={(e) => setText(e.target.value)} placeholder="Read 20 minutes every evening" aria-label="What would you like to do?" enterKeyHint="done" className="!h-12 !text-base" />
        {!text.trim() ? (
          <div className="flex flex-wrap gap-2">
            {IDEAS.map((x) => (
              <Chip key={x} onClick={() => setText(x)}>
                {x}
              </Chip>
            ))}
          </div>
        ) : (
          <>
            <div className="flex items-center gap-4" style={{ "--hc": "68px", "--hc-line": 6 } as CSSProperties}>
              <HabitCircle c={c} label="" />
              <div className="min-w-0" aria-live="polite">
                <p className="truncate text-[17px] font-semibold text-[var(--text)]">{h.name}</p>
                <p className="text-[15px] text-[var(--text-muted)]">{describeHabit(h)}</p>
                {(h.intention || h.reminders.length > 0) && <p className="ui-small">{[h.intention, h.reminders.length ? `Reminds you at ${h.reminders.map(clock).join(" and ")}` : ""].filter(Boolean).join(" · ")}</p>}
              </div>
            </div>
            {rule && offer && (
              <label className="flex items-center justify-between gap-3 rounded-[var(--r-btn)] bg-[var(--well)] px-3.5 py-3">
                <span className="min-w-0 text-[15px] leading-snug text-[var(--text)]">
                  Tick it from {FOLLOW[rule].app}
                  <span className="ui-small block">
                    {FOLLOW[rule].how.charAt(0).toUpperCase()}
                    {FOLLOW[rule].how.slice(1)}. You can still tick it yourself
                  </span>
                </span>
                <Toggle label={`Tick it from ${FOLLOW[rule].app}`} checked={auto} onChange={setAuto} />
              </label>
            )}
            {own && atHome && (
              <div className="flex flex-col gap-3">
                <Segmented
                  label="Who does it"
                  value={who}
                  onChange={setWho}
                  className="w-full"
                  options={[
                    { value: "me", label: "Just me" },
                    { value: "us", label: "With the family" },
                  ]}
                />
                {who === "us" && (
                  <>
                    <p className="ui-small">Everyone gets a piece of the circle, and sees this habit only.</p>
                    <PeoplePicker home selected={people} onChange={setPeople} />
                  </>
                )}
              </div>
            )}
            {more && (
              <div className="hb-set flex flex-col gap-4 pt-4">
                <HabitForm h={h} areas={item.data.settings.areas} set={(patch) => setByHand((b) => ({ ...b, ...patch }))} />
                <div className="flex flex-col gap-1.5">
                  <span className="ui-small font-medium">Remind me</span>
                  <Reminders times={h.reminders} onChange={(reminders) => setByHand((b) => ({ ...b, reminders }))} />
                </div>
              </div>
            )}
          </>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** "Drink water", ticked from Macros: the goal is the one set there. */
function goalOf(offer: CanFollow, type: HabitType, target: number, unit: string): Partial<Habit> {
  if (offer.kind !== "count" && offer.kind !== "duration") return {};
  const own = (type === "count" || type === "duration") && target > 1;
  return own && (!offer.unit || unit === offer.unit) ? {} : offer.goal ? { type: offer.kind, target: offer.goal, unit: offer.unit } : {};
}
