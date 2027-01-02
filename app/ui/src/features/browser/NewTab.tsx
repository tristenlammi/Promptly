import { Check, Search, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useResolvedTheme } from "@/app/ThemeController";
import { DropdownMenu, IconButton, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import { held } from "@/lib/keys/chords";
import { Fav } from "./Fav";
import { history, type Answer } from "./history/api";
import { Omnibox } from "./history/Omnibox";
import { spoken } from "./history/suggest";
import { ImportOffer } from "./ImportOffer";
import { behind } from "./Marks";
import { AboutPrivate } from "./private/About";
import { usePageSize } from "./Site";
import { flat, setLook, useWebStore, visit, web, type Look } from "./store";

interface Site {
  url: string;
  title: string;
}

/** The colour of the app's page, as the start page is told it. */
function canvasColour(): string {
  const said = getComputedStyle(document.documentElement).getPropertyValue("--ground").trim();
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pen) return "";
  pen.fillStyle = said || "#ffffff";
  pen.fillRect(0, 0, 1, 1);
  return `#${[...pen.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/** The person's Today, which the shell lays under the search box (`web/start.rs`). False: do without. */
function useToday(wanted: boolean): "coming" | "there" | "not" {
  const stage = useWebStore((s) => s.state?.start ?? "not");
  const dark = useResolvedTheme() === "dark";
  const colours = useWebStore((s) => s.look.colours);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    let here = true;
    // Once the colours of a changed theme are on the page.
    const at = requestAnimationFrame(() => void web("start", { on: dark, text: canvasColour(), call: colours }).then(() => here && setAsked(true)));
    return () => {
      here = false;
      cancelAnimationFrame(at);
    };
  }, [wanted, dark, colours]);
  if (!wanted) return "not";
  return stage === "not" && !asked ? "coming" : stage;
}

function useSites(from: Look["sites"], most: number): Site[] {
  const marks = useWebStore((s) => s.marks);
  const [used, setUsed] = useState<Site[]>([]);
  useEffect(() => {
    if (from !== "used") return;
    let here = true;
    void history({ do: "suggest", text: "" })
      .then((a) => here && setUsed((a as Answer | null)?.pages ?? []))
      .catch(() => undefined);
    return () => void (here = false);
  }, [from]);
  if (from === "none") return [];
  return (from === "used" ? used : flat(marks).flatMap((b) => (b.url ? [{ url: b.url, title: b.title }] : []))).slice(0, most);
}

/** What a tab shows before it goes anywhere: a place to type, the person's own sites, and their day. */
export function NewTab({ id, narrow, first = true }: { id: number; narrow: boolean; first?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const own = !window.__PP_PRIVATE__;
  const look = useWebStore((s) => s.look);
  const server = useWebStore((s) => !!s.state?.server);
  // There is one of it, for the first of two new tabs side by side.
  const size = usePageSize();
  const today = useToday(own && look.today && server && first);
  const day = today !== "not";
  const sites = useSites(own ? look.sites : "marks", narrow ? 6 : day ? 8 : 12);
  const chosen = (yes: boolean) => (yes ? <Check /> : <span aria-hidden className="size-4 shrink-0" />);
  const choices: MenuEntry[] = [
    ...(server ? [{ label: "Your Today from Promptly", icon: chosen(look.today), onSelect: () => setLook({ today: !look.today }) }, {}] : []),
    { label: "Sites", heading: true },
    { label: "Your bookmarks", icon: chosen(look.sites === "marks"), onSelect: () => setLook({ sites: "marks" }) },
    { label: "The ones you use most", icon: chosen(look.sites === "used"), onSelect: () => setLook({ sites: "used" }) },
    { label: "None", icon: chosen(look.sites === "none"), onSelect: () => setLook({ sites: "none" }) },
  ];
  return (
    <div className={cn("nt", day && "day", today === "there" && "there")} style={{ zoom: size / 100 }}>
      <div className="top">
        <div ref={box} className="q">
          <Search className="i" />
          <Omnibox tab={id} anchor={box} />
        </div>
        {sites.length ? (
          <div className="qs">
            {sites.map((b) => (
              <button key={b.url} type="button" title={b.url} onClick={(e) => void (held(e) ? behind(b) : visit({ text: b.url }, id))} onAuxClick={(e) => e.button === 1 && behind(b)}>
                <Fav url={b.url} size={day ? 26 : 38} />
                <span>{b.title || spoken(b.url)}</span>
              </button>
            ))}
          </div>
        ) : null}
        {!own && !narrow ? <AboutPrivate /> : null}
        {own && (!day || !sites.length) ? <ImportOffer /> : null}
        {own ? (
          <div className="set">
            <DropdownMenu items={choices} trigger={<IconButton label="What the start page shows" icon={<SlidersHorizontal />} />} />
          </div>
        ) : null}
      </div>
      {day ? <div data-start={today === "there" ? "" : undefined} className="under" /> : null}
    </div>
  );
}
