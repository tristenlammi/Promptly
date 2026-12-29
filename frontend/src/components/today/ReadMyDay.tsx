import { useState } from "react";
import { Volume2, X } from "lucide-react";

import { todayApi, type Briefing } from "@/api/today";
import { useTextToSpeech } from "@/hooks/useTextToSpeech";
import { useAuthStore } from "@/store/authStore";
import { apiErrorMessage } from "@/utils/apiError";

/**
 * "Read me my day" (Talk phase 2, WP-T12), at the top of the board: ``start``
 * plays or stops it, ``captions`` go somewhere on the page. It asks the server for the brief at the top of Today, as a script (no AI
 * call), reads it out in your Talk voice, and shows it as captions while it
 * plays. Nothing plays unless you press it.
 */
export function useReadMyDay() {
  const tts = useTextToSpeech();
  const settings = useAuthStore((s) => s.user?.settings);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const playing = tts.speaking || tts.loading;

  const start = async () => {
    if (playing || fetching) {
      tts.stop();
      return;
    }
    setError(null);
    setFetching(true);
    try {
      const b = await todayApi.briefing();
      setBriefing(b);
      const speed = typeof settings?.tts_speed === "number" ? settings.tts_speed : undefined;
      void tts.speak(b.script, { speed });
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't read your day just now."));
    } finally {
      setFetching(false);
    }
  };

  const close = () => {
    tts.stop();
    setBriefing(null);
    setError(null);
  };

  const captions = (
    <>
      {(briefing || error) && (
        <div
          role="region"
          aria-label="Your day, read out"
          aria-live="polite"
          data-testid="read-my-day-captions"
          className="motion-rise-in fixed inset-x-4 bottom-[calc(var(--dock-room,16px)+10px)] z-30 mx-auto max-w-lg rounded-card border border-[var(--border)] bg-[var(--over)] p-4 shadow-lg"
        >
          <div className="mb-2 flex items-center gap-2">
            <Volume2 className="h-4 w-4 text-[var(--text-muted)]" />
            <p className="flex-1 text-sm font-semibold text-[var(--text)]">
              {error ? "Read me my day" : playing ? "Reading your day" : "Your day"}
            </p>
            {playing && (
              <button type="button" onClick={() => tts.stop()} className="rounded-md px-2 py-1 text-xs font-medium text-[var(--text)] hover:bg-[var(--hover)]">
                Stop
              </button>
            )}
            <button type="button" onClick={close} aria-label="Close" className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--hover)]">
              <X className="h-4 w-4" />
            </button>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-[var(--danger)]">
              {error}
            </p>
          ) : briefing ? (
            <div className="space-y-1.5 text-sm text-[var(--text)]">
              <p className="text-[var(--text-muted)]">{briefing.greeting}.</p>
              {briefing.sections.length ? (
                briefing.sections.map((s, i) => <p key={i}>{s.text}</p>)
              ) : (
                <p>There's nothing to tell you about today.</p>
              )}
              {tts.error && <p className="text-xs text-[var(--danger)]">{tts.error}</p>}
              {briefing.sections.some((s) => s.key === "weather") && (
                <p className="pt-1 text-[12.5px] text-[var(--text-muted)]">
                  Weather from{" "}
                  <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" className="underline">
                    Open-Meteo
                  </a>
                </p>
              )}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
  return { playing, fetching, start: () => void start(), captions };
}
