import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";

import type { BriefingSection } from "@/api/types";
import { TestCallsPanel } from "@/components/calls/TestCallsPanel";
import { Button } from "@/components/shared/Button";
import { Select } from "@/components/shared/Field";
import { DEFAULT_VOICE_ID, VOICE_BY_ID, VOICE_GROUPS } from "@/data/voices";
import { useTextToSpeech } from "@/hooks/useTextToSpeech";
import { VoiceSettings } from "@/rtc/ui/VoiceSettings";

import { Choice, More, Row, Rows, Slide, Switch } from "./parts";
import { usePrefs } from "./save";

/** Microphone, speaker, camera, and how you are heard. */
export function Calls() {
  return (
    <>
      <TestCallsPanel />
      <VoiceSettings />
    </>
  );
}

const DAY: [BriefingSection, string][] = [
  ["weather", "Weather"],
  ["sleep", "How you slept, if it was recorded"],
  ["events", "Events, and when to leave"],
  ["tasks", "Tasks for today, and late ones"],
  ["bills", "Bills"],
  ["birthdays", "Birthdays"],
  ["mail", "Who waits for an answer"],
];
const WHO: Record<string, string> = { "American · Female": "American, women", "American · Male": "American, men", "British · Female": "British, women", "British · Male": "British, men" };

/** Promptly out loud: its voice, how you talk with it, and the day read to you. */
export function Talk() {
  const { settings, save, busy } = usePrefs();
  const tts = useTextToSpeech();
  const voice = settings.tts_voice || DEFAULT_VOICE_ID;
  const kept = typeof settings.tts_speed === "number" ? settings.tts_speed : 1;
  const [speed, setSpeed] = useState(kept);
  useEffect(() => setSpeed(kept), [kept]);
  const hear = (id: string) => void tts.speak(`Hello, I'm ${VOICE_BY_ID[id]?.name ?? "Promptly"}. This is how I sound.`, { voice: id });
  const read = new Set<BriefingSection>(settings.briefing_sections ?? DAY.map(([k]) => k));
  const speaking = tts.speaking || tts.loading;

  return (
    <>
      <Rows title="Its voice">
        <Row at="tts-voice" title="Voice">
          <span className="flex max-w-full items-center gap-1">
            <Button size="sm" variant="ghost" loading={tts.loading} leftIcon={speaking ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />} onClick={() => (speaking ? tts.stop() : hear(voice))}>
              {speaking ? "Stop" : "Listen"}
            </Button>
            <Select
              aria-label="Voice"
              className="set-select"
              value={voice}
              onChange={(e) => {
                hear(e.target.value);
                void save({ tts_voice: e.target.value });
              }}
            >
              {VOICE_GROUPS.map((g) => (
                <optgroup key={g.label} label={WHO[g.label] ?? g.label}>
                  {g.voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                      {v.calm ? ", calm" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </span>
        </Row>
        <Slide at="tts-speed" title="Speed" value={speed} min={0.9} max={1.3} step={0.05} show={(v) => `${v.toFixed(2).replace(/0$/, "")}×`} onChange={setSpeed} onDone={() => speed !== kept && void save({ tts_speed: speed })} />
      </Rows>

      <Rows title="Talking with it">
        <Choice
          at="talk-turns"
          title="It answers"
          detail="By a tap is better where it's noisy."
          value={settings.talk_turn_mode === "tap" ? "tap" : "hands_free"}
          onChange={(v) => void save({ talk_turn_mode: v })}
          options={[
            { value: "hands_free", label: "When you pause" },
            { value: "tap", label: "When you tap" },
          ]}
        />
        <Choice
          at="talk-interrupt"
          title="To stop it"
          value={settings.talk_interrupt === "tap" ? "tap" : "talk"}
          onChange={(v) => void save({ talk_interrupt: v })}
          options={[
            { value: "talk", label: "Just talk" },
            { value: "tap", label: "Tap" },
          ]}
        />
        <Switch at="talk-captions" title="Show the words" checked={settings.talk_captions !== false} onChange={(v) => void save({ talk_captions: v })} />
      </Rows>

      <Rows title="Read me my day" hint="What it says when you ask for your day. In the car it leaves email out.">
        {DAY.map(([key, name], i) => (
          <Switch key={key} at={i ? undefined : "briefing"} title={name} checked={read.has(key)} disabled={busy} onChange={(on) => void save({ briefing_sections: DAY.map(([k]) => k).filter((k) => (k === key ? on : read.has(k))) })} />
        ))}
      </Rows>

      <More>
        <Rows>
          <Switch
            at="talk-save"
            title="Keep what you talked about"
            detail="Off: a talk you start outside a chat is gone in an hour, and nothing of it is remembered."
            checked={settings.talk_save !== "temporary"}
            onChange={(on) => void save({ talk_save: on ? "chat" : "temporary" })}
          />
          <Switch
            at="talk-locked"
            title="From a locked phone, by Bluetooth"
            detail="The button of a car or headset starts a talk. Until you unlock, it does only timers, alarms, the shopping list, lights and music at home, and general questions."
            checked={settings.talk_bluetooth_locked === true}
            onChange={(on) => void save({ talk_bluetooth_locked: on })}
          />
        </Rows>
      </More>
    </>
  );
}
