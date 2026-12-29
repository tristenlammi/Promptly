import { ArrowUp, Camera, Check, ChevronDown, Mic, Square } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import { MenuButton } from "@/components/shared/Menu";
import { useDictation } from "@/hooks/useDictation";
import { toast } from "@/store/toastStore";

import { macrosApi, useFoodPool } from "./api";
import { Kcal, PlusRound } from "./bits";
import { Line, lineKcal } from "./Lines";
import { errorText, meals, searchFoods, visibleSlots } from "./lib";
import { onPlate, Plate } from "./plate/Plate";
import { listWords, mealsByUse, onDay, slotName, unitTotal } from "./rows";
import type { BoxAnswer, BoxLine, Food, MealsData, SavedMeal } from "./types";
import type { Macros } from "./useMacros";
import type { ItemHandle } from "@/items/useItem";

/*
 * The one line. Write what you ate, say it, or photograph it; what it makes of
 * the words stands under it (over it on a phone) before anything is logged.
 * Named meals, amounts and days are read by the server's rules, at once; only
 * a food nobody has numbers for goes to a model, for a guess.
 */

const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").trim();
const tail = (text: string) => text.split(/,|\band\b|\bwith\b|&|\+/).pop()!.trim();
const keyOf = (l: BoxLine, i: number) => `${i}:${l.said ?? l.name}`;

function hintsFor(text: string, all: SavedMeal[]): SavedMeal[] {
  const words = plain(text)
    .replace(/^(?:(?:log|add|i had|i ate|had|ate|my|our|the|an?)\s+)+/, "")
    .split(" ")
    .filter((w) => w.length > 1);
  if (!words.length) return [];
  return all.filter((m) => [m.name, ...(m.nicknames ?? [])].some((n) => words.every((w) => plain(n).split(" ").some((x) => x.startsWith(w))))).slice(0, 3);
}

export const Box = forwardRef<
  { focus: () => void },
  { item: ItemHandle<MealsData>; macros: Macros; day: string; today: string; up: boolean; ask: (q: string) => void; onPhoto: () => void; onWriting?: (on: boolean) => void }
>(function Box({ item, macros, day, today, up, ask, onPhoto, onWriting }, ref) {
  const data = meals(item.data);
  const s = data.settings;
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [got, setGot] = useState<{ text: string; answer: BoxAnswer } | null>(null);
  const [lines, setLines] = useState<BoxLine[]>([]);
  const [slot, setSlot] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [away, setAway] = useState(false);
  const [tries, setTries] = useState(0);
  const [shut, setShut] = useState(false);
  const guesses = useRef(new Map<string, BoxLine | null>());
  const picked = useRef(new Map<string, number>());
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);
  const { pool } = useFoodPool(data);

  const words = text.trim();
  const writing = words.length > 0;
  useEffect(() => onWriting?.(writing), [onWriting, writing]);
  // On a phone the answer opens where the last toast is.
  const { hush } = macros;
  useEffect(() => {
    if (up && writing) hush();
  }, [hush, up, writing]);

  const clear = () => {
    setText("");
    setGot(null);
    setLines([]);
    setSlot(null);
    picked.current.clear();
  };
  useEffect(clear, [day]);

  // What the words mean, a breath after the last key. Asked again when the
  // file moved on: the meal made a moment ago has a name now.
  const { revision } = item;
  useEffect(() => {
    if (!words) {
      setGot(null);
      setLines([]);
      return;
    }
    const stop = new AbortController();
    const t = window.setTimeout(() => {
      macrosApi.box(item.fileId, words, macros.just, day, stop.signal).then(
        (answer) => {
          setAway(false);
          setGot({ text: words, answer });
        },
        () => !stop.signal.aborted && setAway(true),
      );
    }, 160);
    return () => {
      window.clearTimeout(t);
      stop.abort();
    };
  }, [words, day, item.fileId, macros.just, tries, revision]);

  // Back online: ask again what the words mean.
  useEffect(() => {
    if (!away) return;
    const again = () => setTries((n) => n + 1);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [away]);

  // Something had long ago: the page needs its day, to change it or make a meal of it.
  const { open: openMonths, data: diary, apart } = item;
  useEffect(() => {
    const ids = got?.answer.kind === "foods" ? got.answer.lines.map((l) => l.log?.entry_id).filter(Boolean) : [];
    if (!ids.length || !Object.keys(apart).length) return;
    const here = new Set(Object.values(diary.days).flatMap((d) => (d.entries ?? []).map((e) => e.id)));
    if (ids.some((id) => !here.has(id as string))) void openMonths().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [got]);

  // Its lines, with the amounts already changed by hand and the guesses had.
  useEffect(() => {
    const a = got?.answer;
    if (a?.kind !== "foods") return setLines([]);
    setLines(
      a.lines.map((l, i) => {
        const known = l.one ? l : guesses.current.get((l.said ?? l.name).toLowerCase()) ?? l;
        const count = picked.current.get(keyOf(l, i));
        return count ? { ...known, count } : known;
      }),
    );
  }, [got]);

  const unknown = got?.answer.kind === "foods" ? got.answer.lines.filter((l) => !l.one).map((l) => l.said ?? l.name) : [];
  const toGuess = unknown.filter((x) => !guesses.current.has(x.toLowerCase())).join("\n");
  useEffect(() => {
    if (!toGuess) return setWaiting(false);
    setWaiting(true);
    const stop = new AbortController();
    const foods = toGuess.split("\n");
    // Not at every key: only when they seem to be done.
    const t = window.setTimeout(() => {
      macrosApi
        .guess(item.fileId, foods, stop.signal)
        .then(
          (out) => foods.forEach((f, i) => guesses.current.set(f.toLowerCase(), out[i] ?? null)),
          () => !stop.signal.aborted && foods.forEach((f) => guesses.current.set(f.toLowerCase(), null)),
        )
        .finally(() => {
          if (stop.signal.aborted) return;
          setWaiting(false);
          setGot((g) => (g ? { ...g } : g));
        });
    }, 800);
    return () => {
      window.clearTimeout(t);
      stop.abort();
    };
  }, [toGuess, item.fileId]);

  const answer = got?.answer;
  const foods = answer?.kind === "foods" ? answer : null;
  const unsure = lines.some((l) => !l.one);
  const where = foods ? { slot: slot ?? foods.slot, date: foods.date, time: foods.time } : null;
  const all = useMemo(() => mealsByUse(item.data), [item.data]);
  const last = tail(words);
  // Only while it reads as food: not beside a question or a change.
  const offer = writing && (!answer || answer.kind === "foods" || answer.kind === "none");
  const hintMeals = useMemo(() => (offer ? hintsFor(words, all) : []).filter((m) => !lines.some((l) => l.log?.meal === m.id)), [offer, words, all, lines]);
  const hintFoods = useMemo(
    () => (offer && last.length > 2 && !hintMeals.length ? searchFoods(pool, last, new Set(data.favourites), 4).filter((f) => !lines.some((l) => l.log?.food_id === f.id || l.name === f.name)) : []).slice(0, 3),
    [offer, last, hintMeals.length, pool, data.favourites, lines],
  );

  const finish = async (a: BoxAnswer, use: BoxLine[]) => {
    if (a.kind === "ask") {
      ask(words);
      return true;
    }
    if (a.kind === "do") return macros.say(words);
    if (a.kind === "foods") return use.length > 0 && use.every((l) => l.one) && macros.logLines(use, { slot: slot ?? a.slot, date: a.date, time: a.time });
    return false;
  };

  const send = async () => {
    if (!writing || busy || waiting) return;
    setBusy(true);
    try {
      let a = got?.text === words ? got.answer : null;
      let use = lines;
      if (!a) {
        a = await macrosApi.box(item.fileId, words, macros.just, day);
        setGot({ text: words, answer: a });
        use = a.kind === "foods" ? a.lines : [];
      }
      if (await finish(a, use)) clear();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const choose = async (id: string) => {
    setBusy(true);
    if (await macros.say(words, id)) clear();
    setBusy(false);
  };
  const putFood = (f: Food) => {
    setText((t) => `${t.slice(0, t.length - tail(t).length)}${f.name.replace(/\s*\(.*?\)/g, "")}`);
    field.current?.focus();
  };

  const mic = useDictation({ autoStop: true, onFinal: (t) => setText((was) => `${was.trim() ? `${was.trim()} ` : ""}${t.replace(/\.$/, "")}`) });
  useEffect(() => void (mic.error && toast.error(mic.error)), [mic.error]);

  useEffect(() => {
    const down = (e: PointerEvent) => !root.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.("[role=menu]") && setShut(true);
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, []);

  const total = lines.reduce((t, l) => t + lineKcal(l), 0);
  const open = writing && !shut && (!!answer && answer.kind !== "none" ? true : hintMeals.length > 0 || hintFoods.length > 0 || away);
  const ready = writing && !waiting && !(foods && (unsure || !lines.length)) && answer?.kind !== "which" && answer?.kind !== "says";
  const name = `${onDay(where?.date ?? day, today)}`;

  return (
    <div ref={root} className="mc-box" data-up={up || undefined} data-open={open || undefined}>
      <form
        className="mc-box-line"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <button type="button" className="ui-ib" aria-label="Take a photo of it" onClick={onPhoto}>
          <Camera className="h-5 w-5" />
        </button>
        <input
          ref={field}
          value={text}
          aria-label="What did you eat?"
          placeholder={mic.isRecording ? "Listening…" : mic.status === "transcribing" ? "Writing it down…" : day === today ? "What did you eat?" : `Add to ${onDay(day, today).replace(/^on /, "")}`}
          enterKeyHint="done"
          autoComplete="off"
          maxLength={500}
          onFocus={() => setShut(false)}
          onChange={(e) => {
            setShut(false);
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && writing) {
              e.stopPropagation();
              clear();
            }
          }}
        />
        {writing && !mic.busy ? (
          <button type="submit" className="mc-send motion-pop-in" disabled={!ready || busy} aria-label={answer?.kind === "ask" ? "Ask" : "Put it in"}>
            {busy || waiting ? <span className="ui-spin" /> : answer?.kind === "ask" ? <ArrowUp className="h-5 w-5" /> : <Check className="h-5 w-5" />}
          </button>
        ) : (
          mic.supported && (
            <button type="button" className="ui-ib" data-on={mic.isRecording || undefined} aria-label={mic.isRecording ? "Done speaking" : "Say what you ate"} disabled={mic.status === "transcribing"} onClick={() => mic.toggle()}>
              {mic.status === "transcribing" ? <span className="ui-spin" /> : mic.isRecording ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-5 w-5" />}
            </button>
          )
        )}
      </form>

      {open && (
        <div className="mc-panel promptly-scroll">
          {foods && lines.length > 0 && where && (
            <>
              <div className="mc-panel-top">
                <MenuButton
                  label="Which meal"
                  placement={up ? "top-start" : "bottom-start"}
                  className="mc-where"
                  items={visibleSlots(s).map((x) => ({ label: x.name, checked: x.id === where.slot, onSelect: () => setSlot(x.id) }))}
                >
                  <b>{slotName(s, where.slot)}</b>, <span data-other={where.date !== today || undefined}>{name}</span> <ChevronDown className="h-4 w-4" />
                </MenuButton>
                {!unsure && <Kcal kcal={total} guess={lines.some((l) => l.guess)} s={s} />}
              </div>
              <ul>
                {lines.map((l, i) => (
                  <Line
                    key={keyOf(foods.lines[i] ?? l, i)}
                    l={l}
                    s={s}
                    waiting={waiting && !l.one}
                    onChange={(x) => {
                      picked.current.set(keyOf(foods.lines[i] ?? l, i), x.count);
                      setLines((ls) => ls.map((y, j) => (j === i ? x : y)));
                    }}
                  />
                ))}
              </ul>
            </>
          )}
          {answer?.kind === "do" && <p className="mc-panel-says">{answer.text}</p>}
          {answer?.kind === "says" && <p className="mc-panel-says">{answer.text}</p>}
          {answer?.kind === "ask" && <p className="mc-panel-says">That's a question. The arrow asks it.</p>}
          {answer?.kind === "which" && (
            <>
              <p className="mc-panel-says">Which one?</p>
              {answer.choices.map((c) => {
                const m = data.meals.find((x) => x.id === c.id);
                return (
                  <button key={c.id} type="button" className="mc-hint" disabled={busy} onClick={() => void choose(c.id)}>
                    {m && <Plate foods={onPlate(m.items)} size={40} />}
                    <span>
                      <b>{c.name}</b>
                      {m && <small>{listWords(m.items)}</small>}
                    </span>
                    <Kcal kcal={c.kcal} s={s} />
                  </button>
                );
              })}
            </>
          )}
          {away && !answer && <p className="mc-panel-says">No connection just now. Your own meals still work.</p>}
          {offer && (hintMeals.length > 0 || hintFoods.length > 0) && (
            <div className="mc-hints">
              {hintMeals.map((m) => (
                <div key={m.id} className="mc-hint">
                  <Plate foods={onPlate(m.items)} size={40} />
                  <span>
                    <b>{m.name}</b>
                    <small>{listWords(m.items)}</small>
                  </span>
                  <Kcal kcal={unitTotal(m.items)} guess={m.items.some((i) => i.estimate)} s={s} />
                  <PlusRound
                    label={`Put ${m.name} in ${onDay(day, today)}`}
                    onClick={() => {
                      macros.logMeal(m);
                      clear();
                    }}
                  />
                </div>
              ))}
              {hintFoods.map((f) => (
                <button key={f.id} type="button" className="mc-hint" onClick={() => putFood(f)}>
                  <span>
                    <b>{f.name}</b>
                    <small>{f.recipe ? "From Recipes" : f.brand || (f.id.startsWith("b:") ? "" : "Your food")}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <span className="sr-only" role="status">
        {macros.said}
      </span>
    </div>
  );
});
