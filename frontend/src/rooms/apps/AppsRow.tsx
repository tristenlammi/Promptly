/**
 * The marks over the list: a tap hides an app or brings it back, holding one
 * (or a right click) shows only that one. A grey dot says that something came
 * in one you've hidden. Only there when another app is connected.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import type { Bootstrap } from "@/api/rooms";
import { Tooltip } from "@/components/shared/Tooltip";

import { flipApp, onlyApp } from "./actions";
import { AppMark } from "./marks";
import { appMode, appName, connected, OWN, waitsIn } from "./model";

const HOLD_MS = 480;
const WORDS = { show: "showing", quiet: "quiet", hide: "hidden" } as const;

export function AppsRow({ b }: { b: Bootstrap }) {
  const qc = useQueryClient();
  const hold = useRef(0);
  const held = useRef(false);
  const apps = connected(b);
  if (!apps.length) return null;
  const stop = () => window.clearTimeout(hold.current);
  const only = (id: string) => {
    held.current = true;
    navigator.vibrate?.(10);
    onlyApp(qc, b, id);
  };
  return (
    <div className="rm-apps" role="group" aria-label="Apps in the list">
      {[OWN, ...apps.map((a) => a.id)].map((id) => {
        const mode = appMode(b, id);
        const name = appName(b, id);
        const waits = waitsIn(b, id);
        return (
          <Tooltip key={id} label={`${name}: ${WORDS[mode]}`}>
            <button
              type="button"
              className="rm-app"
              data-mode={mode}
              aria-pressed={mode !== "hide"}
              aria-label={`${name}, ${WORDS[mode]}${waits ? ", something new" : ""}`}
              onPointerDown={(e) => {
                held.current = false;
                stop();
                if (e.button === 0) hold.current = window.setTimeout(() => only(id), HOLD_MS);
              }}
              onPointerUp={stop}
              onPointerLeave={stop}
              onPointerCancel={stop}
              onContextMenu={(e) => {
                e.preventDefault();
                stop();
                if (!held.current) onlyApp(qc, b, id);
                held.current = false;
              }}
              onClick={() => {
                if (held.current) held.current = false;
                else flipApp(qc, b, id);
              }}
            >
              <AppMark app={id} name={name} />
              {waits && <i aria-hidden />}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
