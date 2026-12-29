import { Pause, Play } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Attachment, VoiceMeta } from "@/api/rooms";
import { cn } from "@/utils/cn";

import { clock, isPlayed, markPlayed, useVoicePlayer, voicePlayer } from "../voicePlayer";

/** ``levels`` stretched or shrunk to ``n`` bars (a gentle ripple when there are none). */
function bars(levels: number[], n: number): number[] {
  if (n <= 0) return [];
  if (!levels.length) return Array.from({ length: n }, (_, i) => 0.18 + 0.12 * Math.abs(Math.sin(i * 0.7)));
  return Array.from({ length: n }, (_, i) => {
    const a = Math.floor((i * levels.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * levels.length) / n));
    return Math.max(...levels.slice(a, b));
  });
}

/** A transcript older than this that never arrived isn't coming. */
const WORDS_WAIT_MS = 10 * 60_000;

/**
 * A voice message: play / pause, a waveform to tap or drag through (arrow
 * keys too), its length, and 1× / 1.5× / 2×. A dot marks one you haven't
 * played. Its words sit underneath once the server has them.
 */
export function VoiceMessage({
  messageId,
  voice,
  attachment,
  own,
  meId,
  sentAt,
}: {
  messageId: string;
  voice: VoiceMeta;
  attachment: Attachment | undefined;
  own: boolean;
  meId: string;
  sentAt: string;
}) {
  const player = useVoicePlayer();
  const wave = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(40);
  const [open, setOpen] = useState(false);
  const mine = player.id === messageId;
  const playing = mine && player.playing;
  const src = attachment ? (voice.play ? `${attachment.url}&play=1` : attachment.url) : null;
  const known = voice.duration_ms / 1000;
  const duration = known || (mine ? player.duration : 0);
  const pos = mine ? Math.min(player.pos, duration || player.pos) : 0;
  const unplayed = !own && !isPlayed(meId, messageId);
  const failed = mine && player.failed;

  useLayoutEffect(() => {
    const el = wave.current;
    if (!el) return;
    const fit = () => setCount(Math.max(14, Math.min(40, Math.floor(el.clientWidth / 5))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The playback copy arrived while this was loaded but couldn't play
  // (Safari and a Chrome recording): try again with it.
  const lastSrc = useRef(src);
  useEffect(() => {
    if (lastSrc.current === src) return;
    lastSrc.current = src;
    if (src && mine && player.failed) voicePlayer.play(messageId, src, player.pos);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  const levels = useMemo(() => bars(voice.peaks, count), [voice.peaks, count]);
  const done = duration ? pos / duration : 0;

  const toggle = () => {
    if (!src) return;
    if (!playing) markPlayed(meId, messageId);
    voicePlayer.toggle(messageId, src);
  };
  const seek = (sec: number) => {
    if (!src || !duration) return;
    const t = Math.max(0, Math.min(duration - 0.05, sec));
    if (mine) voicePlayer.seek(t);
    else {
      markPlayed(meId, messageId);
      voicePlayer.play(messageId, src, t);
    }
  };
  const seekAt = (clientX: number) => {
    const el = wave.current;
    if (!el || !duration) return;
    const r = el.getBoundingClientRect();
    seek(((clientX - r.left) / r.width) * duration);
  };

  const words = (voice.transcript ?? "").trim();
  const waiting = voice.state === "pending" && Date.now() - new Date(sentAt).getTime() < WORDS_WAIT_MS;

  return (
    <div className="rm-voice" data-voice-message={messageId}>
      <div className="rm-bub rm-voice-bar">
        <button type="button" onClick={toggle} disabled={!src} data-no-press aria-label={playing ? "Pause voice message" : unplayed ? "Play voice message (not played yet)" : "Play voice message"} className="rm-voice-play">
          {playing ? <Pause aria-hidden /> : <Play aria-hidden className="ml-0.5" />}
          {unplayed && <span aria-hidden className="rm-voice-new" />}
        </button>
        <div
          ref={wave}
          role="slider"
          tabIndex={0}
          data-no-press
          aria-label="Position in the voice message"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(pos)}
          aria-valuetext={`${clock(pos * 1000)} of ${clock(duration * 1000)}`}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            seekAt(e.clientX);
          }}
          onPointerMove={(e) => e.buttons === 1 && seekAt(e.clientX)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 15 : 5;
            if (e.key === "ArrowRight" || e.key === "ArrowUp") seek(pos + step);
            else if (e.key === "ArrowLeft" || e.key === "ArrowDown") seek(pos - step);
            else if (e.key === "Home") seek(0);
            else if (e.key === " " || e.key === "Enter") toggle();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
          className="rm-wave"
        >
          {levels.map((v, i) => (
            <i key={i} aria-hidden data-on={(i + 0.5) / levels.length <= done || undefined} style={{ height: `${Math.max(12, Math.round(v * 100))}%` }} />
          ))}
        </div>
        <span className="text-[13px] tabular-nums text-[var(--text-muted)]">{clock((mine && (pos > 0 || playing) ? pos : duration) * 1000)}</span>
        {mine && (
          <button type="button" data-no-press onClick={() => voicePlayer.nextSpeed()} aria-label={`Playback speed ${player.speed}×. Change speed`} title="Playback speed" className="rm-voice-speed ui-reach">
            {player.speed}×
          </button>
        )}
      </div>
      {failed ? (
        <p className="rm-said" role="status">
          {voice.play ? "This couldn't be played here. Try again in a moment." : "Getting this ready to play on this device…"}
        </p>
      ) : words ? (
        <div className="rm-said">
          <span className={cn("select-text whitespace-pre-wrap break-words", !open && "line-clamp-4")}>{words}</span>
          {words.length > 170 && (
            <button type="button" data-no-press onClick={() => setOpen(!open)} aria-expanded={open} className="ui-reach font-semibold text-[var(--text)]">
              {open ? "Less" : "All of it"}
            </button>
          )}
        </div>
      ) : waiting ? (
        <p className="rm-said" role="status">
          Writing out the words…
        </p>
      ) : voice.state === "done" ? (
        <p className="rm-said">No words were heard.</p>
      ) : null}
    </div>
  );
}

/** A voice message that's still being sent. */
export function VoicePending({ duration_ms, peaks }: { duration_ms: number; peaks: number[] }) {
  return (
    <div className="rm-bub rm-voice-bar">
      <span className="rm-voice-play">
        <Play aria-hidden className="ml-0.5" />
      </span>
      <span className="rm-wave" aria-hidden>
        {bars(peaks, 30).map((v, i) => (
          <i key={i} style={{ height: `${Math.max(12, Math.round(v * 100))}%` }} />
        ))}
      </span>
      <span className="sr-only">Voice message</span>
      <span className="text-[13px] tabular-nums text-[var(--text-muted)]">{clock(duration_ms)}</span>
    </div>
  );
}
