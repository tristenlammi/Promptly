import { ArrowLeft, ArrowRight, Download, Ellipsis, Folder, KeyRound, Lock, Minus, PanelLeft, PanelRight, Plus, RotateCw, Square, Star, Volume2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, SegmentedControl } from "@/components/ui";
import { BrowserLogo, Logo, PromptlyLogo } from "@/components/Logo";
import { cn } from "@/lib/cn";
import { LAYOUT_CHOICES } from "./layouts";
import { setLook, useWebStore, type Layout, type Look } from "./store";

/** The screen behind "Change layout": every choice, and what it looks like, before it is used. */
export function LayoutPicker() {
  const now = useWebStore((s) => s.look);
  const [look, set] = useState<Look>(now);
  const shut = () => useWebStore.setState({ choosing: false });
  const pick = (l: Partial<Look>) => set((had) => ({ ...had, ...l }));
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Change layout" className="picker" onKeyDown={(e) => e.key === "Escape" && shut()}>
      <div className="desk">
        <div className="pick">
          <Choice label="Layout">
            <SegmentedControl<Layout> aria-label="Layout" value={look.layout} onChange={(layout) => pick({ layout })} segments={LAYOUT_CHOICES} />
          </Choice>
          <Choice label="Tabs">
            <SegmentedControl<Look["side"]>
              aria-label="Tabs"
              value={look.side}
              onChange={(side) => pick({ side })}
              segments={[
                { value: "left", label: "Left" },
                { value: "right", label: "Right" },
              ]}
            />
          </Choice>
          <Choice label="Bookmarks">
            <SegmentedControl<"on" | "off">
              aria-label="Bookmarks"
              value={look.marks ? "on" : "off"}
              onChange={(v) => pick({ marks: v === "on" })}
              segments={[
                { value: "on", label: "Shown" },
                { value: "off", label: "Hidden" },
              ]}
            />
          </Choice>
          <span className="end">
            <Button variant="ghost" onClick={shut}>
              Cancel
            </Button>
            <Button
              variant="primary"
              autoFocus
              onClick={() => {
                setLook(look);
                shut();
              }}
            >
              Use this layout
            </Button>
          </span>
        </div>
        <p className="why">{LAYOUT_CHOICES.find((l) => l.value === look.layout)?.about}</p>
        <Preview look={look} />
      </div>
    </div>,
    document.body,
  );
}

function Choice({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="set">
      <span aria-hidden>{label}</span>
      {children}
    </div>
  );
}

const WIDTH = 1360;
const HEIGHT = 820;

/** A browser with made-up sites in it, in the real one's own clothes. */
function Preview({ look }: { look: Look }) {
  const box = useRef<HTMLDivElement>(null);
  const [by, setBy] = useState(0.6);
  useLayoutEffect(() => {
    const fit = () => {
      const r = box.current?.getBoundingClientRect();
      if (r?.width) setBy(Math.min(1, r.width / WIDTH, Math.max(0.3, (window.innerHeight - r.top - 28) / HEIGHT)));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [look.layout]);
  const { layout, side, marks } = look;
  const ib = (icon: React.ReactNode, off = false) => <span className={cn("ib", off && "off")}>{icon}</span>;
  const nav = (
    <>
      {ib(<ArrowLeft className="i" />)}
      {ib(<ArrowRight className="i" />, true)}
      {ib(<RotateCw className="i" />)}
    </>
  );
  const address = (
    <div className="addr">
      <span className="site">
        <Lock className="i" />
      </span>
      <span className="u">
        <b>southshorewalks.example</b>/low-tide
      </span>
      {ib(<KeyRound className="i" />)}
      {layout === "side" ? null : ib(<Star className="i" />)}
    </div>
  );
  const more = (
    <>
      {ib(<Download className="i" />)}
      {ib(<Ellipsis className="i" />)}
    </>
  );
  const ctl = (
    <div className="ctl">
      {[Minus, Square, X].map((I, i) => (
        <span key={i}>
          <I className="i" />
        </span>
      ))}
    </div>
  );
  const sw = (
    <div className="switch">
      <span>
        <PromptlyLogo className="size-4" />
        Promptly
      </span>
      <span>
        <Logo className="size-4" />
        Projects
      </span>
      <span className="on">
        <BrowserLogo className="size-4" />
        Browser
      </span>
    </div>
  );
  const small = (
    <div className="switch small">
      <span>
        <PromptlyLogo className="size-4" />
      </span>
      <span>
        <Logo className="size-4" />
      </span>
      <span className="on">
        <BrowserLogo className="size-4" />
      </span>
    </div>
  );
  const fold = ib(side === "left" ? <PanelLeft className="i" /> : <PanelRight className="i" />);
  const names = [
    ["H", "#90587f", "School portal"],
    ["T", "#96690f", "Power bill"],
    ["W", "#36797a", "Swim club"],
  ] as const;
  const fav = (l: string, c: string) => (
    <span className="fav" style={{ background: c, width: 16, height: 16, lineHeight: "16px", fontSize: 10, borderRadius: 4 }}>
      {l}
    </span>
  );
  const bar = marks ? (
    <div className="marks">
      {names.map(([l, c, n]) => (
        <span key={n} className="m">
          {fav(l, c)}
          {n}
        </span>
      ))}
      <span className="m">
        <Folder className="i" />
        Holiday
      </span>
    </div>
  ) : null;
  const row = (l: string, c: string, n: string, on = false, sound = false) => (
    <div key={n} className={cn("t", on && "on")}>
      <span className="b">
        {fav(l, c)}
        <span className="n">{n}</span>
      </span>
      {sound ? (
        <span className="snd">
          <Volume2 className="i" />
        </span>
      ) : null}
    </div>
  );
  const tabs = (
    <div className="tabs">
      {layout === "side" ? (
        <>
          <div className="sidehead">
            {nav}
            <span className="sp" />
            {ib(<Star className="i" />)}
          </div>
          {address}
        </>
      ) : null}
      <div className="pins">
        {[["M", "#b9583a"], ["C", "#5a6ca3"], ["V", "#96690f"], ["N", "#5b7a3d"]].map(([l, c]) => (
          <span key={l} className="pin">
            {fav(l!, c!)}
          </span>
        ))}
      </div>
      <div className="tl">
        {row("F", "#5a6ca3", "Fernhill Library")}
        {row("S", "#36797a", "Low tide walks", true)}
        {row("R", "#90587f", "Kitchen radio", false, true)}
        <div style={{ "--group": "var(--tile-4)" } as React.CSSProperties}>
          <div className="grp">
            <i />
            <span>Holiday</span>
          </div>
          <div className="in">
            {row("B", "#5b7a3d", "Bay cottages")}
            {row("L", "#5a6ca3", "Ferry timetable")}
          </div>
        </div>
        <div className="new">
          <Plus className="i" />
          <span>New tab</span>
        </div>
      </div>
      <div className="foot">
        {ib(<KeyRound className="i" />)}
        {layout === "side" ? more : null}
        <span className="sp" />
        {layout === "tall" ? null : fold}
      </div>
    </div>
  );
  const page = (
    <div className="sheet">
      <div className="art">
        <svg viewBox="0 0 1000 262" preserveAspectRatio="xMidYMid slice">
          <rect width="1000" height="262" fill="#cfe0e0" />
          <circle cx="742" cy="84" r="30" fill="#f3dba2" />
          <path d="M0 128Q190 82 380 118T760 108T1000 126V262H0z" fill="#8fb1b2" />
          <path d="M0 162Q260 126 520 158T1000 148V262H0z" fill="#4d8286" />
          <path d="M0 204Q220 176 470 204T1000 188V262H0z" fill="#d9c59a" />
        </svg>
        <div>
          <h2>Four walks you can only do at low tide</h2>
          <p>Twice a day the sea steps back and leaves a path. The causeway to Gull Rock is open for about three hours. Start as the water is still leaving and you will have the whole crossing to yourself.</p>
          <p>Wear shoes that can get wet. The sand between the second and third markers holds a little water even on the driest days.</p>
        </div>
      </div>
    </div>
  );
  return (
    <div ref={box} className="hold" aria-hidden inert style={{ height: HEIGHT * by }}>
      <div className={cn("win", layout, side)} style={{ width: WIDTH, height: HEIGHT, transform: `scale(${by})` }}>
        {layout === "tall" ? (
          <div className="top">
            {side === "left" ? (
              <div className="corner">
                {small}
                <span className="sp" />
                {fold}
              </div>
            ) : null}
            <div className="over">
              {side === "right" ? small : null}
              {nav}
              <div className="mid">{address}</div>
              {more}
              {side === "left" ? ctl : null}
            </div>
            {side === "right" ? (
              <div className="corner">
                {fold}
                <span className="sp" />
                {ctl}
              </div>
            ) : null}
          </div>
        ) : layout === "row" ? (
          <div className="top">
            {sw}
            <span className="gap" />
            {nav}
            <div className="mid">{address}</div>
            {more}
            {ctl}
          </div>
        ) : (
          <div className="top">
            <span className="half" />
            {sw}
            <span className="half end">{ctl}</span>
          </div>
        )}
        {layout === "row" || layout === "side" ? bar : null}
        <div className="body">
          {tabs}
          <div className="main">
            {layout === "rows" ? (
              <>
                <div className="tools">
                  {nav}
                  {address}
                  {more}
                </div>
                {bar}
              </>
            ) : null}
            {layout === "tall" ? bar : null}
            {page}
          </div>
        </div>
      </div>
    </div>
  );
}
