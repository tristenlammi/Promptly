import { useMutation } from "@tanstack/react-query";
import { KeyRound, Trash2 } from "lucide-react";
import { useState } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { homeAutomationsApi, type FlowNode, type MusicChoice } from "@/api/homeAutomations";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { actionsFor, byRoom, canBeStep, changeChoice, COLOURS, colourName, DAY_NAMES, fromSchedule, goneFrom, opensSomething, stateChoice, stepWords, toSchedule } from "./steps";

/**
 * The picked step's settings, in plain words: which device, what to do with
 * it. Every choice is a list of what this home really has, so nothing has to
 * be typed but a kind of music or a wait.
 */

const field = "hm-field disabled:opacity-60";
const label = "mb-1.5 block text-[13px] font-medium";

type Patch = { type?: string; data: Record<string, unknown> };

function DevicePicker({
  id,
  home,
  value,
  keep,
  disabled,
  onPick,
}: {
  id: string;
  home: Home;
  value: { box?: unknown; entity?: unknown };
  keep: (e: HomeEntity) => boolean;
  disabled: boolean;
  onPick: (e: HomeEntity) => void;
}) {
  const groups = byRoom(home, keep);
  const current = value.entity ? `${value.box}|${value.entity}` : "";
  const known = home.entities.some((e) => `${e.box_id}|${e.id}` === current);
  return (
    <select
      id={id}
      className={field}
      disabled={disabled}
      value={current}
      onChange={(ev) => {
        const e = home.entities.find((x) => `${x.box_id}|${x.id}` === ev.target.value);
        if (e) onPick(e);
      }}
    >
      <option value="" disabled>Pick one…</option>
      {current && !known && <option value={current}>No longer in this home</option>}
      {groups.map((g) => (
        <optgroup key={g.room} label={g.room}>
          {g.list.map((e) => (
            <option key={`${e.box_id}|${e.id}`} value={`${e.box_id}|${e.id}`}>{e.name}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

function Days({ value, disabled, onChange }: { value: number[]; disabled: boolean; onChange: (days: number[]) => void }) {
  const all = value.length === 0 || value.length === 7;
  return (
    <div role="group" aria-label="Days" className="flex flex-wrap gap-1.5">
      {DAY_NAMES.map((d, i) => {
        const on = all || value.includes(i);
        return (
          <button
            key={d}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            onClick={() => {
              const now = all ? DAY_NAMES.map((_, n) => n) : value;
              const next = now.includes(i) ? now.filter((x) => x !== i) : [...now, i].sort();
              onChange(next.length === 7 || next.length === 0 ? [] : next);
            }}
            className={cn("h-11 min-w-11 flex-1 rounded-[14px] border text-[13px] font-medium transition", on ? "border-[var(--highlight)] bg-[var(--highlight-soft)]" : "border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--hover)]")}
          >
            {d}
          </button>
        );
      })}
    </div>
  );
}

export function StepForm({ home, node, canEdit, onChange, onRemove }: { home: Home; node: FlowNode; canEdit: boolean; onChange: (patch: Patch) => void; onRemove: () => void }) {
  const d = node.data ?? {};
  const set = (more: Record<string, unknown>) => onChange({ data: { ...d, ...more } });
  const off = !canEdit;
  const words = stepWords(node, home);
  const isStart = node.type.startsWith("trigger.");
  const gone = goneFrom(node, home);
  const entity = home.entities.find((e) => e.id === d.entity && e.box_id === d.box);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="hm-muted text-[13px]">{isStart ? "How it starts" : words.title}</p>
        <p className="text-[17px] font-semibold leading-snug tracking-tight">{words.line}</p>
        {gone && <p role="status" className="mt-2 text-[13px] text-[var(--warning-text)]">{gone} isn't in this home any more. Pick another{canEdit ? "" : ", or ask someone who looks after this home to"}.</p>}
      </div>

      {isStart && (
        <>
          <div>
            <label htmlFor="start-kind" className={label}>Start it</label>
            <select
              id="start-kind"
              className={field}
              disabled={off}
              value={node.type}
              onChange={(e) => {
                const type = e.target.value;
                if (type === "trigger.schedule") onChange({ type, data: toSchedule({ time: "07:00", days: [] }) });
                else if (type === "trigger.home_state") onChange({ type, data: { box: "", entity: "", name: "", state: "on" } });
                else onChange({ type, data: {} });
              }}
            >
              <option value="trigger.manual">When someone asks</option>
              <option value="trigger.schedule">At a time</option>
              <option value="trigger.home_state">When a device changes</option>
            </select>
          </div>
          {node.type === "trigger.manual" && (
            <p className="hm-muted text-[13px]">It runs when someone says or types one of its phrases to the assistant, or taps Run on the Home page.</p>
          )}
          {node.type === "trigger.schedule" && (
            <>
              <div>
                <label htmlFor="start-time" className={label}>At</label>
                <input id="start-time" type="time" className={field} disabled={off} value={fromSchedule(d).time} onChange={(e) => onChange({ data: toSchedule({ ...fromSchedule(d), time: e.target.value || "07:00" }) })} />
              </div>
              <div>
                <p className={label}>On</p>
                <Days value={fromSchedule(d).days} disabled={off} onChange={(days) => onChange({ data: toSchedule({ ...fromSchedule(d), days }) })} />
              </div>
              <p className="hm-muted text-[13px]">Its phrases and the Run button still work too.</p>
            </>
          )}
          {node.type === "trigger.home_state" && (
            <>
              <div>
                <label htmlFor="start-device" className={label}>When</label>
                <DevicePicker id="start-device" home={home} value={d} keep={() => true} disabled={off} onPick={(e) => set({ box: e.box_id, entity: e.id, name: e.name })} />
              </div>
              <div>
                <label htmlFor="start-state" className={label}>Does this</label>
                <select id="start-state" className={field} disabled={off} value={d.state === "off" ? "off" : "on"} onChange={(e) => set({ state: e.target.value })}>
                  <option value="on">{changeChoice(entity).on}</option>
                  <option value="off">{changeChoice(entity).off}</option>
                </select>
              </div>
            </>
          )}
        </>
      )}

      {node.type === "home.device" && (
        <>
          <div>
            <label htmlFor="step-device" className={label}>Device</label>
            <DevicePicker
              id="step-device"
              home={home}
              value={d}
              keep={canBeStep}
              disabled={off}
              onPick={(e) => {
                // The same thing done by another device, if it can.
                const same = actionsFor(e).some((c) => c.action === d.action);
                const first = same ? { action: String(d.action), value: d.value ?? null } : actionsFor(e)[0];
                set({ box: e.box_id, entity: e.id, name: e.name, action: first?.action ?? "turn_on", value: first?.value ?? null });
              }}
            />
          </div>
          {entity && <DeviceAction entity={entity} data={d} disabled={off} set={set} />}
          {opensSomething(entity, d.action) && <LetsIn home={home} />}
        </>
      )}

      {node.type === "home.lights" && (
        <>
          <div>
            <label htmlFor="step-room" className={label}>Room</label>
            <select
              id="step-room"
              className={field}
              disabled={off}
              value={d.area ? `${d.box}|${d.area}` : ""}
              onChange={(e) => {
                const [box, area] = e.target.value.split("|");
                set({ box, area, name: home.areas.find((a) => a.id === area)?.name ?? "" });
              }}
            >
              <option value="" disabled>Pick one…</option>
              {node.type === "home.lights" && gone && <option value={`${d.box}|${d.area}`}>No longer in this home</option>}
              {roomsWithLights(home).map((r) => (
                <option key={`${r.box}|${r.area}`} value={`${r.box}|${r.area}`}>{r.name}</option>
              ))}
            </select>
          </div>
          <OnOff id="step-lights" value={d.on !== false} disabled={off} onChange={(on) => set({ on })} />
        </>
      )}

      {node.type === "home.music" && <MusicStep home={home} data={d} disabled={off} set={set} />}

      {node.type === "flow.delay" && <Wait seconds={Number(d.seconds ?? 60)} disabled={off} onChange={(seconds) => set({ seconds })} />}

      {node.type === "control.home_state" && (
        <>
          <div>
            <label htmlFor="check-device" className={label}>Device</label>
            <DevicePicker id="check-device" home={home} value={d} keep={() => true} disabled={off} onPick={(e) => set({ box: e.box_id, entity: e.id, name: e.name })} />
          </div>
          <div>
            <label htmlFor="check-state" className={label}>Yes when it</label>
            <select id="check-state" className={field} disabled={off} value={d.state === "off" ? "off" : "on"} onChange={(e) => set({ state: e.target.value })}>
              <option value="on">{stateChoice(entity).on}</option>
              <option value="off">{stateChoice(entity).off}</option>
            </select>
          </div>
          <p className="hm-muted text-[13px]">Join “Yes” and “No” to what should happen each way. A way with nothing joined just stops there.</p>
        </>
      )}

      {node.type === "control.time" && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="check-from" className={label}>From</label>
              <input id="check-from" type="time" className={field} disabled={off} value={String(d.start ?? "18:00")} onChange={(e) => set({ start: e.target.value || "18:00" })} />
            </div>
            <div>
              <label htmlFor="check-to" className={label}>Until</label>
              <input id="check-to" type="time" className={field} disabled={off} value={String(d.end ?? "23:00")} onChange={(e) => set({ end: e.target.value || "23:00" })} />
            </div>
          </div>
          <div>
            <p className={label}>On</p>
            <Days value={(d.days as number[]) ?? []} disabled={off} onChange={(days) => set({ days })} />
          </div>
          <p className="hm-muted text-[13px]">An end earlier than the start runs past midnight. Join “Yes” and “No” to what should happen each way.</p>
        </>
      )}

      {canEdit && !isStart && (
        <button type="button" onClick={onRemove} className="hm-link !ml-0 self-start !px-0 !text-[var(--danger)]">
          <Trash2 className="h-4 w-4" aria-hidden /> Remove this step
        </button>
      )}
    </div>
  );
}

/** Unlocking or opening on its own: what that takes, and who can then start it. */
function LetsIn({ home }: { home: Home }) {
  return (
    <p className="flex gap-2.5 rounded-2xl bg-[var(--highlight-soft)] px-3.5 py-3 text-[13px]" role="note">
      <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
      <span>{home.pin ? "Saving this asks for the home's PIN. After that, anyone in this home can run it from its button, without the PIN. Starting it by voice stays off until you turn that on too." : "This needs a home PIN, and this home has none. Set one in Home settings first."}</span>
    </p>
  );
}

function roomsWithLights(home: Home): { box: string; area: string; name: string }[] {
  const names = new Map(home.areas.map((a) => [a.id, a.name]));
  const seen = new Map<string, { box: string; area: string; name: string }>();
  for (const e of home.entities) {
    if (e.domain !== "light" || !e.area || !names.has(e.area)) continue;
    seen.set(`${e.box_id}|${e.area}`, { box: e.box_id, area: e.area, name: names.get(e.area)! });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function OnOff({ id, value, disabled, onChange }: { id: string; value: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <div>
      <label htmlFor={id} className={label}>Turn them</label>
      <select id={id} className={field} disabled={disabled} value={value ? "on" : "off"} onChange={(e) => onChange(e.target.value === "on")}>
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </div>
  );
}

function DeviceAction({ entity, data, disabled, set }: { entity: HomeEntity; data: Record<string, unknown>; disabled: boolean; set: (more: Record<string, unknown>) => void }) {
  const choices = actionsFor(entity);
  const index = Math.max(0, choices.findIndex((c) => c.action === data.action && (c.value === undefined || c.value === data.value)));
  const choice = choices[index];
  const light = (data.value && typeof data.value === "object" ? data.value : {}) as Record<string, unknown>;
  return (
    <>
      <div>
        <label htmlFor="step-action" className={label}>Do this</label>
        <select
          id="step-action"
          className={field}
          disabled={disabled}
          value={index}
          onChange={(e) => {
            const c = choices[Number(e.target.value)];
            const value = c.needs === "light" ? { bri: 50 } : c.needs === "percent" ? 30 : c.needs === "preset" ? 1 : c.value ?? null;
            set({ action: c.action, value });
          }}
        >
          {choices.map((c, i) => (
            <option key={`${c.action}-${i}`} value={i}>{c.name}</option>
          ))}
        </select>
      </div>
      {choice?.needs === "light" && (
        <>
          <div>
            <label htmlFor="step-bri" className={label}>Brightness: {typeof light.bri === "number" ? `${light.bri}%` : "as it is"}</label>
            <input
              id="step-bri"
              type="range"
              min={1}
              max={100}
              disabled={disabled}
              value={typeof light.bri === "number" ? light.bri : 50}
              onChange={(e) => set({ value: { ...light, bri: Number(e.target.value) } })}
              className="w-full accent-[var(--text)]"
            />
          </div>
          <div>
            <label htmlFor="step-colour" className={label}>Colour</label>
            <select
              id="step-colour"
              className={field}
              disabled={disabled}
              value={colourName(light)}
              onChange={(e) => {
                const c = COLOURS.find((x) => x.name === e.target.value);
                const { k: _k, rgb: _rgb, ...rest } = light;
                void _k;
                void _rgb;
                set({ value: { ...rest, ...(c?.value ?? {}), ...(c || typeof rest.bri === "number" ? {} : { bri: 50 }) } });
              }}
            >
              <option value="">Leave it as it is</option>
              {COLOURS.map((c) => (
                <option key={c.name} value={c.name}>{c.name}</option>
              ))}
            </select>
          </div>
        </>
      )}
      {choice?.needs === "percent" && (
        <div>
          <label htmlFor="step-percent" className={label}>{data.action === "volume" ? "Volume" : data.action === "position" ? "How far open" : "Speed"}: {Number(data.value ?? 30)}{data.action === "volume" ? "" : "%"}</label>
          <input id="step-percent" type="range" min={0} max={100} disabled={disabled} value={Number(data.value ?? 30)} onChange={(e) => set({ value: Number(e.target.value) })} className="w-full accent-[var(--text)]" />
        </div>
      )}
      {choice?.needs === "preset" && (
        <div>
          <label htmlFor="step-preset" className={label}>Preset number</label>
          <input id="step-preset" type="number" min={1} max={20} className={field} disabled={disabled} value={Number(data.value ?? 1)} onChange={(e) => set({ value: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} />
          <p className="hm-muted mt-1.5 text-[13px]">A favourite saved on the speaker itself, by its number.</p>
        </div>
      )}
    </>
  );
}

function Wait({ seconds, disabled, onChange }: { seconds: number; disabled: boolean; onChange: (seconds: number) => void }) {
  const inMinutes = seconds >= 60 && seconds % 60 === 0;
  const [unit, setUnit] = useState<"s" | "m">(inMinutes ? "m" : "s");
  const shown = unit === "m" ? Math.max(1, Math.round(seconds / 60)) : seconds;
  const clamp = (n: number, u: "s" | "m") => Math.max(1, Math.min(u === "m" ? 30 : 1800, Math.round(n) || 1));
  return (
    <div>
      <label htmlFor="step-wait" className={label}>Wait for</label>
      <div className="flex gap-2">
        <input id="step-wait" type="number" min={1} max={unit === "m" ? 30 : 1800} className={field} disabled={disabled} value={shown} onChange={(e) => onChange(clamp(Number(e.target.value), unit) * (unit === "m" ? 60 : 1))} />
        <select
          aria-label="Seconds or minutes"
          className={cn(field, "w-32")}
          disabled={disabled}
          value={unit}
          onChange={(e) => {
            const u = e.target.value as "s" | "m";
            setUnit(u);
            onChange(clamp(shown, u) * (u === "m" ? 60 : 1));
          }}
        >
          <option value="s">seconds</option>
          <option value="m">minutes</option>
        </select>
      </div>
      <p className="hm-muted mt-1.5 text-[13px]">Up to 30 minutes. If the server restarts while it waits, the rest doesn't happen.</p>
    </div>
  );
}

function MusicStep({ home, data, disabled, set }: { home: Home; data: Record<string, unknown>; disabled: boolean; set: (more: Record<string, unknown>) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<MusicChoice[] | null>(null);
  const picking = Boolean(data.uri);
  const [mode, setMode] = useState<"kind" | "pick">(picking ? "pick" : "kind");
  const search = useMutation({
    mutationFn: () => homeAutomationsApi.music(home.id, String(data.box), q.trim()),
    onSuccess: setFound,
    meta: { silent: true }, // (said below, not in a toast as well)
  });
  const volume = typeof data.volume === "number" ? data.volume : null;
  return (
    <>
      <div>
        <label htmlFor="music-speaker" className={label}>Speaker</label>
        <DevicePicker id="music-speaker" home={home} value={data} keep={(e) => e.domain === "media_player"} disabled={disabled} onPick={(e) => set({ box: e.box_id, entity: e.id, name: e.name })} />
      </div>
      <div>
        <label htmlFor="music-mode" className={label}>Play</label>
        <select
          id="music-mode"
          className={field}
          disabled={disabled}
          value={mode}
          onChange={(e) => {
            const m = e.target.value as "kind" | "pick";
            setMode(m);
            if (m === "kind") set({ uri: "", label: "" });
          }}
        >
          <option value="kind">A kind of music</option>
          <option value="pick">Something I pick</option>
        </select>
      </div>
      {mode === "kind" && (
        <div>
          <label htmlFor="music-kind" className={label}>What kind</label>
          <input id="music-kind" className={field} disabled={disabled} maxLength={120} placeholder="jazz, relaxing, 90s rock…" value={String(data.query ?? "")} onChange={(e) => set({ query: e.target.value, uri: "", label: "" })} />
          <p className="hm-muted mt-1.5 text-[13px]">It starts a mix that fits. Leave it empty for something you've played here lately. This needs the Music Assistant integration in Home Assistant.</p>
        </div>
      )}
      {mode === "pick" && (
        <div className="flex flex-col gap-2">
          {picking && <p className="rounded-2xl bg-[var(--highlight-soft)] px-3.5 py-3">{String(data.label || "Picked")}</p>}
          {!disabled && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (q.trim() && data.entity) search.mutate();
              }}
            >
              <label htmlFor="music-find" className="sr-only">Find music</label>
              <input id="music-find" className={field} value={q} maxLength={120} placeholder="An artist, album, song or playlist" onChange={(e) => setQ(e.target.value)} />
              <button type="submit" className="hm-btn !min-h-12 !rounded-2xl !px-4" disabled={!q.trim() || !data.entity || search.isPending}>{search.isPending ? "Looking…" : "Find"}</button>
            </form>
          )}
          {!data.entity && <p className="hm-muted text-[13px]">Pick the speaker first.</p>}
          {search.isError && <p role="alert" className="text-xs text-[var(--danger)]">{apiErrorMessage(search.error, "Couldn't search. Try again.")}</p>}
          {found && found.length === 0 && <p className="hm-muted text-[13px]">Nothing found. Try other words.</p>}
          {found && found.length > 0 && (
            <ul className="flex flex-col divide-y divide-[var(--border)] overflow-hidden rounded-2xl border border-[var(--border)]" aria-label="What was found">
              {found.map((r) => (
                <li key={r.uri}>
                  <button
                    type="button"
                    className={cn("flex min-h-11 w-full items-center px-3.5 py-2 text-left hover:bg-[var(--hover)]", data.uri === r.uri && "bg-[var(--highlight-soft)] font-medium")}
                    onClick={() => set({ uri: r.uri, label: r.words, query: "" })}
                  >
                    {r.words}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {picking && (
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-5 w-5 accent-[var(--text)]" disabled={disabled} checked={data.shuffle === true} onChange={(e) => set({ shuffle: e.target.checked })} />
              Shuffle it
            </label>
          )}
        </div>
      )}
      <div>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-5 w-5 accent-[var(--text)]" disabled={disabled} checked={volume !== null} onChange={(e) => set({ volume: e.target.checked ? 30 : null })} />
          Set the volume first
        </label>
        {volume !== null && (
          <>
            <label htmlFor="music-volume" className="sr-only">Volume</label>
            <input id="music-volume" type="range" min={0} max={100} disabled={disabled} value={volume} onChange={(e) => set({ volume: Number(e.target.value) })} className="mt-2 w-full accent-[var(--text)]" />
            <p className="hm-muted text-[13px]">Volume {volume}</p>
          </>
        )}
      </div>
    </>
  );
}
