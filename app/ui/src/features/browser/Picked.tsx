import { Check, Copy, FileText, FolderKanban, Languages, Save, Search, Sparkles, StickyNote } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DropdownMenu, Spinner, type MenuEntry } from "@/components/ui";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { getDraft, setDraftText } from "@/features/composer/draftStore";
import { cn } from "@/lib/cn";
import type { PpSelected, PpWebState, PpWebTab } from "@/lib/shell";
import { useProjectsOn } from "@/features/promptly/store";
import { useProject } from "@/stores";
import { chatHere, readySpare } from "./chat/chats";
import { convert, countryOf, CURRENCIES, currencyOf, foreign, type Found } from "./convert";
import { stage, useDrag } from "./drag";
import { ratesNow, savable, saveText, translate } from "./keep";
import { hostOf, setLook, shown, useWebStore, web, type Look } from "./store";

const LANGUAGES: [code: string, name: string][] = [
  ["en", "English"], ["ar", "Arabic"], ["zh", "Chinese (Simplified)"], ["cs", "Czech"], ["da", "Danish"], ["nl", "Dutch"], ["fi", "Finnish"], ["fr", "French"], ["de", "German"], ["el", "Greek"], ["he", "Hebrew"], ["hi", "Hindi"], ["id", "Indonesian"], ["it", "Italian"],
  ["ja", "Japanese"], ["ko", "Korean"], ["no", "Norwegian"], ["pl", "Polish"], ["pt", "Portuguese"], ["ro", "Romanian"], ["ru", "Russian"], ["es", "Spanish"], ["sv", "Swedish"], ["th", "Thai"], ["tr", "Turkish"], ["uk", "Ukrainian"], ["vi", "Vietnamese"],
];
/** The language the person reads: what they chose, or the app's. */
export function ownLanguage(chosen: string): [code: string, name: string] {
  return LANGUAGES.find(([, n]) => n === chosen) ?? LANGUAGES.find(([c]) => c === navigator.language.slice(0, 2)) ?? LANGUAGES[0]!;
}
const homeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The entries of "When text is selected" in the browser's menu. */
export function pickedEntries({ picked, money, language }: Look): MenuEntry[] {
  const tick = (on: boolean) => <Check className={on ? undefined : "invisible"} />;
  const when: [Look["picked"], string][] = [["always", "Always show the bar"], ["useful", "Only to convert or translate"], ["never", "Never show it"]];
  const here = currencyOf(ratesNow().country ?? countryOf(homeZone()));
  const name = new Intl.DisplayNames("en", { type: "currency" });
  return [
    ...when.map(([w, label]) => ({ label, icon: tick(picked === w), onSelect: () => setLook({ picked: w }) })),
    {},
    { label: "Show prices in", icon: tick(false), items: [{ label: `Where I am (${here})`, icon: tick(!money), onSelect: () => setLook({ money: "" }) }, {}, ...CURRENCIES.map((c) => ({ label: `${name.of(c)} (${c})`, icon: tick(money === c), onSelect: () => setLook({ money: c }) }))] },
    { label: "Translate into", icon: tick(false), items: LANGUAGES.map(([, n]) => ({ label: n, icon: tick(ownLanguage(language)[1] === n), onSelect: () => setLook({ language: n }) })) },
  ];
}

/** The words to look for: a search takes a sentence or two, not a page. */
export function sought(text: string): string {
  const all = text.replace(/\s+/g, " ").trim();
  if (all.length <= 300) return all;
  const cut = all.slice(0, 300);
  return cut.slice(0, cut.lastIndexOf(" ") > 200 ? cut.lastIndexOf(" ") : 300);
}

/** Opens the chat beside the page with a question begun about these words. */
export async function askAbout(state: PpWebState, text: string) {
  setLook({ chat: true });
  window.focus();
  const thread = chatHere(state) ?? (await readySpare());
  if (!thread) return;
  // The page goes with the message, and what is selected on it whole.
  const quote = text.replace(/\s+/g, " ").trim();
  const draft = getDraft(thread).text.trimEnd();
  setDraftText(thread, `${draft ? `${draft}\n\n` : ""}About "${quote.length > 160 ? `${quote.slice(0, 159)}…` : quote}": `);
  setTimeout(() => {
    const input = document.querySelector<HTMLTextAreaElement>(".chat textarea");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }, 140);
}

/** Should the bar come for this at all? One word will do, to look it up; a lone sign is a slip. */
export function worth(when: Look["picked"], text: string, found: Found | null, other: boolean): boolean {
  if (when === "never") return false;
  if (found || other) return true;
  return when === "always" && text.trim().length > 1 && /[\p{L}\p{N}]/u.test(text);
}

/** The bar by the text that is selected on a page: what it is in the person's own measure, and what can be done with it. */
export function Picked({ state }: { state: PpWebState }) {
  const [now, setNow] = useState<{ id: number; what: PpSelected; n: number } | null>(null);
  const look = useWebStore((s) => s.look);
  const drag = useDrag((s) => s.id !== null);
  useEffect(() => {
    ratesNow();
    let n = 0;
    const on = ({ detail: { id, what } }: WindowEventMap["pp-shell:web-select"]) => setNow((had) => (what ? { id, what, n: ++n } : had?.id === id ? null : had));
    window.addEventListener("pp-shell:web-select", on);
    return () => window.removeEventListener("pp-shell:web-select", on);
  }, []);
  const tab = now ? state.tabs.find((t) => t.id === now.id) : undefined;
  // Another page, another tab, the vault: it goes with what it was about.
  const url = tab?.url;
  const seen = shown(state).tabs.map((t) => `${t.id} ${t.url}`).join("\n");
  useEffect(() => setNow(null), [seen, state.panel]);

  const own = ownLanguage(look.language);
  const told = useMemo(() => {
    if (!now || !url) return null;
    const { country, rates } = ratesNow();
    const zone = homeZone();
    const at = country ?? countryOf(zone);
    const { text, lang } = now.what;
    const found = convert(text, { country: at, currency: look.money || currencyOf(at), zone, rates, now: new Date() }, { host: hostOf(url), lang });
    return { found, other: foreign(text, lang, own[0]) };
  }, [now, url, look.money, own]);

  if (!now || !tab || !told || drag || state.panel) return null;
  const free = savable(tab);
  if (!worth(look.picked, now.what.text, told.found, told.other && free) || (!free && !told.found)) return null;
  return <Bar key={now.n} state={state} tab={tab} what={now.what} found={told.found} other={told.other} free={free} language={own[1]} close={() => setNow(null)} />;
}

function Bar({ state, tab, what, found, other, free, language, close }: { state: PpWebState; tab: PpWebTab; what: PpSelected; found: Found | null; other: boolean; free: boolean; language: string; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [words, setWords] = useState<{ text?: string; from?: string; error?: string } | null>(null);
  const on = useProjectsOn();
  const project = useProject(state.groups.find((g) => g.id === tab.group)?.project);

  // By the first line, above it; under the last when there is no room.
  useLayoutEffect(() => {
    const el = box.current;
    const pane = stage.panes.find((p) => p.id === tab.id)?.area;
    if (!el || !pane) return;
    const by = (pane[2] - pane[0]) / what.wide;
    const [l, t, r, b] = what.at.map((n) => n * by) as [number, number, number, number];
    const { width, height } = el.getBoundingClientRect();
    const x = Math.min(Math.max(pane[0] + (l + r) / 2 - width / 2, pane[0] + 4), pane[2] - width - 4);
    const above = pane[1] + t - height - 2;
    const under = pane[1] + b + 2;
    const y = above >= pane[1] + 2 ? above : under + height <= pane[3] - 2 ? under : pane[1] + 4;
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
  });

  const turn = async () => {
    setWords({});
    try {
      setWords(await translate(tab.id, what.text, language));
    } catch (e) {
      setWords({ error: (e as Error).message });
    }
  };
  const talk = () => {
    close();
    void askAbout(state, what.text);
  };
  const search = (back: boolean) => {
    close();
    void web("new", { text: sought(what.text), kind: "search", back });
  };
  const save = (to: Parameters<typeof saveText>[2]) => {
    close();
    void saveText(tab, what.text, to);
  };
  const cut = what.more ? "Only the first 5,000 characters" : undefined;

  return (
    <div ref={box} data-bubble className="picked" role="group" aria-label="About the selected text">
      <div>
        {found ? (
          <div className="as">
            <span title={found.note}>
              <b>{found.to}</b>
              <small>{found.from}</small>
            </span>
            <CopyButton text={found.to} />
          </div>
        ) : null}
        {words ? (
          <div className="as said">
            {words.error ? (
              <span role="alert">{words.error}</span>
            ) : words.text === undefined ? (
              <span className="flex items-center gap-2">
                <Spinner size="sm" label="Translating" /> Translating…
              </span>
            ) : (
              <>
                <span>
                  <span className="t9">{words.text}</span>
                  <small>
                    {words.from ? `${words.from} to ${language}` : `In ${language}`}
                    {cut ? `. ${cut}.` : ""}
                  </small>
                </span>
                <CopyButton text={words.text} />
              </>
            )}
          </div>
        ) : null}
        {free ? (
          <div className="do">
            {other && (!words || words.error) ? (
              <button type="button" className="first" onClick={() => void turn()}>
                <Languages /> Translate
              </button>
            ) : null}
            <button type="button" onClick={talk}>
              <Sparkles /> Ask
            </button>
            <button type="button" title="Search the web, in a new tab" onClick={(e) => search(e.ctrlKey)} onAuxClick={(e) => e.button === 1 && search(true)}>
              <Search /> Search
            </button>
            {!other && (!words || words.error) && !found ? (
              <button type="button" onClick={() => void turn()} title={`Translate into ${language}`}>
                <Languages /> Translate
              </button>
            ) : null}
            <DropdownMenu
              align="end"
              trigger={
                <button type="button" title={cut}>
                  <Save /> Save
                </button>
              }
              items={[
                { label: "To Notes", icon: <StickyNote />, onSelect: () => save("note") },
                { label: "To Files, as a document", icon: <FileText />, onSelect: () => save("document") },
                ...(!on ? [] : [project
                  ? { label: `For ${project.name}`, icon: <ProjectTile project={project} size="sm" />, onSelect: () => save({ project: project.id }) }
                  : { label: "For a project (tie these tabs to one first)", icon: <FolderKanban />, disabled: true }]),
              ]}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={cn("cp", done && "ok")} aria-label={done ? "Copied" : "Copy"} title={done ? "Copied" : "Copy"} onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}>
      {done ? <Check /> : <Copy />}
    </button>
  );
}
