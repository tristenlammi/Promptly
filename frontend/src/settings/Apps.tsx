import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { AvailableModel, WebSearchMode } from "@/api/types";
import { Mark } from "@/components/shared/Mark";
import { Button } from "@/components/shared/Button";
import { TextArea } from "@/components/shared/Field";
import { useCanUseAutomations } from "@/hooks/useCanUseAutomations";
import { useAvailableModels } from "@/hooks/useProviders";
import { useAllApps } from "@/items/navApps";
import { APP_COLOURS } from "@/items/appColours";
import { notesApi } from "@/notes/api";
import { useModelStore } from "@/store/modelStore";

import { APP_SETTINGS } from "./all";
import { Choice, Go, Pick, Row, Rows, Switch } from "./parts";
import { usePrefs } from "./save";

/** Pages a person can leave out (``settings.hidden_nav``). Nothing is deleted. */
const OPTIONAL: [key: string, name: string, words: string][] = [
  ["workspaces", "Workspaces", "Chats, files and notes shared with others"],
  ["places", "Places", "Trips, photos and events on one map"],
  ["tasks", "AI tasks", "What Promptly does for you, on time"],
];

/** Which apps there are, and the way to each one's own settings. */
export function Apps() {
  const { settings, save, busy } = usePrefs();
  const canAutomate = useCanUseAutomations();
  const { all } = useAllApps();
  const { data: notes } = useQuery({ queryKey: ["notes-my-search"], queryFn: notesApi.mySearch, staleTime: 5 * 60_000, retry: false });
  const hidden = settings.hidden_nav ?? [];
  const own = all.flatMap((app) => {
    const to = APP_SETTINGS[app.id];
    return to && (app.id !== "notes" || notes?.available) ? [{ app, to }] : [];
  });
  return (
    <>
      <Rows title="Settings of one app" hint="You find them inside the app too.">
        {own.map(({ app, to }) => (
          <Go key={app.id} at={`app-${app.id}`} to={to} title={app.name} leading={<Mark icon={app.glyph} colour={APP_COLOURS[app.id]} size={28} />} />
        ))}
      </Rows>
      <Rows title="Show these too" hint="Off, an app is only out of sight. Nothing in it is deleted.">
        {OPTIONAL.filter(([key]) => key !== "tasks" || canAutomate).map(([key, name, words]) => (
          <Switch
            key={key}
            at={`show-${key}`}
            title={name}
            detail={words}
            checked={!hidden.includes(key)}
            disabled={busy}
            onChange={(on) => void save({ hidden_nav: on ? hidden.filter((k) => k !== key) : [...new Set([...hidden, key])] })}
          />
        ))}
      </Rows>
      <Rows title="More apps">
        <Go at="get-apps" to="/apps/store" title="Get more apps" />
        <Go at="install" to="/apps/install" title="On your phone and computer" detail="As an app of its own" />
      </Rows>
    </>
  );
}

const LONGEST = 8000;
const WEB: Record<WebSearchMode, string> = {
  off: "It answers from what it knows.",
  auto: "When a question needs today's facts.",
  always: "Before every answer.",
};

/** How Promptly answers in a new chat, and in Ask. */
export function Chats() {
  const { settings, save, busy } = usePrefs();
  const { data: models = [], isLoading } = useAvailableModels();
  const setDefault = useModelStore((s) => s.setDefault);
  const id = settings.default_model_id && settings.default_provider_id ? `${settings.default_provider_id}::${settings.default_model_id}` : "";
  const gone = !!id && !isLoading && !models.some((m) => `${m.provider_id}::${m.model_id}` === id);
  const web = settings.default_web_search_mode ?? "auto";

  const model = async (next: AvailableModel | null) => {
    const before = [settings.default_provider_id ?? null, settings.default_model_id ?? null] as const;
    setDefault(next?.provider_id ?? null, next?.model_id ?? null);
    const ok = await save(
      { default_provider_id: next?.provider_id ?? "", default_model_id: next?.model_id ?? "" },
      { default_provider_id: next?.provider_id, default_model_id: next?.model_id },
    );
    if (!ok) setDefault(...before);
  };

  return (
    <>
      <Rows title="New chats" hint="In a chat you can always choose otherwise.">
        <Pick
          at="default-model"
          title="Model"
          detail={gone ? "The one you chose isn't here any more. The first of the list answers until you choose again." : undefined}
          value={id}
          disabled={isLoading}
          onChange={(v) => void model(models.find((m) => `${m.provider_id}::${m.model_id}` === v) ?? null)}
        >
          <option value="">{isLoading ? "Loading" : "The first of the list"}</option>
          {gone && <option value={id}>Not here any more</option>}
          {models.map((m) => (
            <option key={`${m.provider_id}::${m.model_id}`} value={`${m.provider_id}::${m.model_id}`}>
              {m.display_name} ({m.provider_name})
            </option>
          ))}
        </Pick>
        <Switch
          at="tools"
          title="It may do things"
          detail="Look on the web, read your notes, make a PDF or a picture. Off, it only writes."
          checked={settings.default_tools_enabled ?? true}
          disabled={busy}
          onChange={(v) => void save({ default_tools_enabled: v })}
        />
        <Choice<WebSearchMode>
          at="web-search"
          title="Search the web"
          detail={WEB[web]}
          value={web}
          onChange={(v) => void save({ default_web_search_mode: v })}
          options={[
            { value: "off", label: "Never" },
            { value: "auto", label: "When needed" },
            { value: "always", label: "Always" },
          ]}
        />
      </Rows>
      <Instructions kept={settings.custom_system_prompt ?? ""} save={(v) => save({ custom_system_prompt: v })} />
      <Rows>
        <Go at="saved-prompts" to="/automations?tab=prompts" title="Saved prompts" detail="Type / in a chat to use one" />
      </Rows>
    </>
  );
}

/** Long words, so with a Save of their own. */
function Instructions({ kept, save }: { kept: string; save: (v: string) => Promise<boolean> }) {
  const [now, setNow] = useState(kept);
  const [busy, setBusy] = useState(false);
  const was = useRef(kept);
  // Changed on another device: taken over, unless something is being written here.
  useEffect(() => {
    if (kept === was.current) return;
    const before = was.current;
    was.current = kept;
    setNow((v) => (v === before ? kept : v));
  }, [kept]);
  const changed = now.trim() !== kept;
  return (
    <Rows title="How it should answer" hint="In every chat. What you say in a chat or a workspace itself goes before this.">
      <Row at="instructions" title="" under className="set-long">
        <TextArea aria-label="How it should answer" value={now} rows={4} maxLength={LONGEST} disabled={busy} onChange={(e) => setNow(e.target.value)} placeholder="Keep it short. I'm vegetarian. Answer in British English." />
        {(changed || now.length > LONGEST * 0.9) && (
          <span className="motion-fade-in flex w-full items-center justify-between gap-3">
            <span className="ui-small">{now.length > LONGEST * 0.9 ? `${(LONGEST - now.length).toLocaleString()} letters left` : ""}</span>
            <span className="flex gap-2">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setNow(kept)}>
                Undo
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={busy}
                disabled={!changed}
                onClick={async () => {
                  setBusy(true);
                  const next = now.trim();
                  if (await save(next)) {
                    was.current = next;
                    setNow(next);
                  }
                  setBusy(false);
                }}
              >
                Save
              </Button>
            </span>
          </span>
        )}
      </Row>
    </Rows>
  );
}
