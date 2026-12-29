/**
 * How you sound and what you hear in calls (Settings, Voice and calls; and the
 * cog in the voice panel). The microphone, speaker and camera are kept on this
 * device; everything else follows the person.
 */
import { Keyboard, Mic, Play, Square, Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Select } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { Toggle } from "@/components/shared/Toggle";
import { Choice, More, Pick, Row, Rows, Slide, Switch } from "@/settings/parts";
import { cn } from "@/utils/cn";

import { fallbackWords, type NoisePref } from "../audio/engines";
import { savedDevice, testSoundUrl, useMediaDevices } from "../devices";
import { canChooseSpeaker } from "../livekit";
import { voice } from "../voice/actions";
import { allowedQualities, qualityWords, type StreamHint } from "../voice/goLive";
import { useMicTest, useVoice, useVoiceLevel, useVoiceSettings } from "../voice/hooks";
import type { VoicePrefs } from "../voice/prefs";
import { VOICE_ACCENT_STYLE } from "./bits";
import { useVoiceUi } from "./uiStore";
import { keyName, permissionSteps, SHORTCUTS } from "./words";

const NOISE: Record<NoisePref, string> = {
  enhanced: "Takes out keyboards, dogs and fans.",
  standard: "Your browser's own filter: good against a steady hum.",
  off: "For a good microphone, or music.",
};

/** A meter (-60..0 dB) with the voice-activity threshold drawn on it. */
function Meter({ db, thresholdDb, open, label }: { db: number | null; thresholdDb?: number | null; open?: boolean; label: string }) {
  const pct = db === null ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const th = thresholdDb === null || thresholdDb === undefined ? null : Math.max(0, Math.min(100, ((thresholdDb + 60) / 60) * 100));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]"
    >
      <div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-75" style={{ width: `${pct}%`, background: open === false ? "var(--warning)" : "var(--success)" }} />
      {th !== null && <div className="absolute inset-y-0 w-0.5 bg-[var(--text)]" style={{ left: `${th}%` }} aria-hidden />}
    </div>
  );
}

function KeybindButton({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const [listening, setListening] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!listening) return;
    const key = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        setListening(false);
        return;
      }
      onChange(e.code);
      setListening(false);
    };
    const mouse = (e: MouseEvent) => {
      // Side buttons only: a left / right click is just a click.
      if (e.button >= 3) {
        e.preventDefault();
        onChange(`Mouse${e.button}`);
        setListening(false);
      } else if (e.target !== btn.current) setListening(false);
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("mousedown", mouse, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("mousedown", mouse, true);
    };
  }, [listening, onChange]);
  return (
    <button
      ref={btn}
      type="button"
      onClick={() => setListening((v) => !v)}
      aria-label={listening ? "Press the key to use for push to talk (Escape to cancel)" : `Push to talk key: ${keyName(value)}. Change`}
      className={cn(
        "ui-field inline-flex !w-auto min-w-[9rem] items-center justify-center gap-2 font-medium",
        listening && "text-[var(--danger-ink)]",
      )}
      data-testid="ptt-keybind"
    >
      <Keyboard className="h-4 w-4" />
      {listening ? "Press a key…" : <kbd className="font-mono">{keyName(value)}</kbd>}
    </button>
  );
}

export function VoiceSettings() {
  const { prefs } = useVoiceSettings();
  const devices = useMediaDevices();
  const s = useVoice((v) => ({ noise: v.noise, status: v.status, maxStream: v.maxStream, speaking: v.speaking }));
  const inVoice = s.status === "connected";
  const myLevel = useVoiceLevel("me");
  const test = useMicTest();
  const [mic, setMic] = useState(() => savedDevice("mic"));
  const [speaker, setSpeaker] = useState(() => savedDevice("speaker"));
  const [camera, setCamera] = useState(() => savedDevice("camera"));
  const [hear, setHear] = useState(false);
  const [preview, setPreview] = useState<MediaStream | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  const set = (patch: Partial<VoicePrefs>) => void voice.updatePrefs(patch);

  useEffect(() => {
    if (video.current) video.current.srcObject = preview;
  }, [preview]);
  useEffect(() => () => preview?.getTracks().forEach((t) => t.stop()), [preview]);
  // Labels come once a device was allowed.
  useEffect(() => {
    if (test.running) void devices.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [test.running]);

  const reading = test.reading;
  const meterDb = reading ? reading.db : inVoice ? myLevel * 60 - 60 : null;
  const thresholdDb = prefs.input_mode === "vad" ? (prefs.auto_sensitivity ? (reading?.thresholdDb ?? null) : prefs.sensitivity_db) : null;
  const noiseReason = s.noise.pref === "enhanced" && s.noise.reason ? s.noise.reason : test.choice?.reason ?? null;
  const maxStream = inVoice ? s.maxStream : "1080p60";

  const togglePreview = async () => {
    if (preview) {
      setPreview(null);
      return;
    }
    setPreviewErr(null);
    try {
      setPreview(await navigator.mediaDevices.getUserMedia({ video: { deviceId: camera ? { exact: camera } : undefined } }));
      void devices.refresh();
    } catch (err) {
      const name = (err as { name?: string })?.name;
      setPreviewErr(name === "NotAllowedError" ? `Your browser blocked the camera. ${permissionSteps()}` : "No camera could be started.");
    }
  };

  const sound = () => {
    const a = new Audio(testSoundUrl()) as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    a.volume = Math.min(1, prefs.output_volume / 100);
    if (speaker && a.setSinkId) void a.setSinkId(speaker).catch(() => undefined);
    void a.play().catch(() => undefined);
  };

  const key = (code: string) => <kbd className="rounded-md bg-[var(--well)] px-2 py-0.5 font-mono text-[length:var(--t-small)] text-[var(--text)]">{code}</kbd>;
  const testing = test.running
    ? hear
      ? "This is how others hear you. Use headphones, or you'll hear an echo."
      : "Talk as you always do: the bar should pass the line."
    : test.errorKind === "mic-denied"
      ? `Your browser blocked the microphone. ${permissionSteps()}`
      : test.errorKind === "mic-missing"
        ? "No microphone found. Plug one in and try again."
        : test.errorKind
          ? "Your microphone didn't start. Another app may be using it."
          : inVoice
            ? "This is your microphone in the call now."
            : null;

  return (
    <div className="flex flex-col gap-7" style={VOICE_ACCENT_STYLE} data-testid="voice-settings">
      <Rows title="Microphone and speaker" hint={!devices.labelled && devices.mics.length > 0 ? "Their names show once you've checked the microphone." : undefined}>
        <Pick
          at="microphone"
          title="Microphone"
          value={mic}
          onChange={(id) => {
            setMic(id);
            void voice.setInputDevice(id);
            if (test.running) void test.start({ loopback: hear, micId: id });
          }}
        >
          <option value="">This device's own</option>
          {devices.mics.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `Microphone ${i + 1}`}
            </option>
          ))}
        </Pick>
        {canChooseSpeaker() ? (
          <Row at="speaker" title="Speaker">
            <span className="flex max-w-full items-center gap-1">
              <Button size="sm" variant="ghost" leftIcon={<Play className="h-4 w-4" />} onClick={sound}>
                Try
              </Button>
              <Select
                aria-label="Speaker"
                className="set-select"
                value={speaker}
                onChange={(e) => {
                  setSpeaker(e.target.value);
                  void voice.setOutputDevice(e.target.value);
                }}
              >
                <option value="">This device's own</option>
                {devices.speakers.map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Speaker ${i + 1}`}
                  </option>
                ))}
              </Select>
            </span>
          </Row>
        ) : (
          <Row at="speaker" title="Speaker" detail="This browser plays through the speaker your device uses now.">
            <Button size="sm" variant="ghost" leftIcon={<Play className="h-4 w-4" />} onClick={sound}>
              Try
            </Button>
          </Row>
        )}
        <Row at="check-microphone" title="Check your microphone" detail={testing} under={test.running || inVoice}>
          {(test.running || inVoice) && <Meter db={meterDb} thresholdDb={thresholdDb} open={reading?.open} label="How loud your microphone is" />}
          <span className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              loading={test.starting}
              leftIcon={test.running ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              onClick={() => (test.running ? test.stop() : void test.start({ loopback: hear, micId: mic, speakerId: speaker }))}
            >
              {test.running ? "Stop" : "Check"}
            </Button>
            {test.running && (
              <span className="flex items-center gap-2 text-[length:var(--t-body)]">
                <Toggle
                  label="Hear yourself"
                  checked={hear}
                  onChange={(on) => {
                    setHear(on);
                    test.setLoopback(on);
                  }}
                />
                Hear yourself
              </span>
            )}
          </span>
        </Row>
      </Rows>

      <Rows title="Camera">
        <Row at="camera" title="Camera">
          <span className="flex max-w-full items-center gap-1">
            <Button size="sm" variant="ghost" leftIcon={<Video className="h-4 w-4" />} onClick={() => void togglePreview()}>
              {preview ? "Hide" : "Look"}
            </Button>
            <Select
              aria-label="Camera"
              className="set-select"
              value={camera}
              onChange={(e) => {
                setCamera(e.target.value);
                void voice.setCameraDevice(e.target.value);
                if (preview) setPreview(null);
              }}
            >
              <option value="">This device's own</option>
              {devices.cameras.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Camera ${i + 1}`}
                </option>
              ))}
            </Select>
          </span>
          {preview && <video ref={video} autoPlay playsInline muted className="motion-fade-in aspect-video w-full max-w-sm rounded-[var(--r-btn)] bg-black object-cover" style={{ transform: "scaleX(-1)" }} aria-label="You, in the camera" />}
          {previewErr && <span className="ui-small w-full !text-[var(--danger-ink)]">{previewErr}</span>}
        </Row>
      </Rows>

      <Rows title="In a call">
        <Choice<"vad" | "ptt">
          at="input-mode"
          title="You are heard"
          value={prefs.input_mode}
          onChange={(v) => set({ input_mode: v })}
          options={[
            { value: "vad", label: "When you talk" },
            { value: "ptt", label: "While you hold a key" },
          ]}
        />
        {prefs.input_mode === "ptt" && (
          <Row
            at="talk-key"
            title="The key to hold"
            detail={
              <span data-testid="ptt-game-tip">
                Works only while Promptly is in front. In a game,{" "}
                <button type="button" className="underline underline-offset-2" onClick={() => set({ input_mode: "vad" })} data-testid="use-voice-activity">
                  be heard when you talk
                </button>
                .
              </span>
            }
          >
            <KeybindButton value={prefs.ptt_key} onChange={(code) => set({ ptt_key: code })} />
          </Row>
        )}
        <Switch at="call-sounds" title="Sounds" detail="When somebody comes or goes, and when you mute." checked={prefs.sounds} onChange={(v) => set({ sounds: v })} />
        <Switch at="data-saver" title="Use less data" detail="No cameras, and a shared screen only when you ask for it." checked={prefs.data_saver} onChange={(v) => set({ data_saver: v })} />
      </Rows>

      <More>
        <Rows title="How loud">
          <Slide at="input-volume" title="You, for others" value={prefs.input_volume} min={0} max={200} step={5} unit="%" onChange={(v) => set({ input_volume: v })} />
          <Slide at="output-volume" title="Others, for you" value={prefs.output_volume} min={0} max={200} step={5} unit="%" onChange={(v) => set({ output_volume: v })} />
        </Rows>
        <Rows title="Noise">
          <Row at="noise" title="Take out noise" detail={NOISE[prefs.noise]}>
            <Segmented<NoisePref>
              label="Take out noise"
              value={prefs.noise}
              onChange={(v) => set({ noise: v })}
              options={[
                { value: "enhanced", label: "Well" },
                { value: "standard", label: "A little" },
                { value: "off", label: "Off" },
              ]}
            />
            {prefs.noise === "enhanced" && noiseReason && (
              <span className="ui-small w-full !text-[var(--warning-ink)]" data-testid="noise-fallback">
                {fallbackWords(noiseReason)}
              </span>
            )}
          </Row>
          <Switch at="echo" title="Take out echo" detail="Off only if you use headphones." checked={prefs.echo} onChange={(v) => set({ echo: v })} />
          <Switch at="even-volume" title="Keep your voice even" detail="When you lean in or away." checked={prefs.agc} onChange={(v) => set({ agc: v })} />
          {prefs.input_mode === "vad" ? (
            <Switch at="sensitivity" title="Find out by itself when you talk" checked={prefs.auto_sensitivity} onChange={(v) => set({ auto_sensitivity: v })} />
          ) : (
            <Slide at="release-delay" title="Keep listening after the key" value={prefs.ptt_release_ms} min={0} max={1000} step={20} unit=" ms" onChange={(v) => set({ ptt_release_ms: v })} />
          )}
          {prefs.input_mode === "vad" && !prefs.auto_sensitivity && (
            <Slide
              title="How loud you have to be"
              detail="Cut off? Move it left. Noise comes through? Move it right."
              value={prefs.sensitivity_db}
              min={-60}
              max={0}
              unit=" dB"
              onChange={(v) => set({ sensitivity_db: v })}
            />
          )}
        </Rows>
        <Rows title="Showing your screen">
          <Pick at="stream-quality" title="Quality" value={prefs.stream_quality} onChange={(v) => set({ stream_quality: v as VoicePrefs["stream_quality"] })}>
            {allowedQualities(maxStream).map((q) => (
              <option key={q} value={q}>
                {qualityWords(q)}
              </option>
            ))}
          </Pick>
          <Choice<StreamHint>
            at="stream-hint"
            title="Best for"
            value={prefs.stream_hint}
            onChange={(v) => set({ stream_hint: v })}
            options={[
              { value: "motion", label: "Moving pictures" },
              { value: "detail", label: "Words" },
            ]}
          />
        </Rows>
        <Rows title="Keys in a call">
          <Row at="call-keys" title="Mute yourself">
            {key(SHORTCUTS.mute)}
          </Row>
          <Row title="Hear nobody">{key(SHORTCUTS.deafen)}</Row>
        </Rows>
      </More>
    </div>
  );
}

/** The same over any page (the cog in the voice panel). */
export function VoiceSettingsSheet() {
  const open = useVoiceUi((s) => s.settingsOpen);
  const close = useVoiceUi((s) => s.closeSettings);
  return (
    <Dialog open={open} onClose={close} title="Voice and calls" size="lg">
      {open && <VoiceSettings />}
    </Dialog>
  );
}
