import { Maximize2 } from "lucide-react";
import { LAYOUT_CHOICES } from "@/features/browser/layouts";
import { setLook, useWebStore, web, type Layout, type Look } from "@/features/browser/store";
import { leaveAppSettings } from "@/features/promptly/store";
import { Button, SegmentedControl, Select, Switch } from "@/components/ui";
import { cn } from "@/lib/cn";
import { ThemePicker } from "../ThemePicker";
import { Heading, Row, SectionTitle } from "../ui";

/** How the browser looks: its layout, its bar of bookmarks, and what a new tab shows. */
export function BrowserAppearance() {
  const look = useWebStore((s) => s.look);
  const server = useWebStore((s) => !!s.state?.server);
  const large = () => {
    void web("show");
    leaveAppSettings();
    useWebStore.setState({ choosing: true });
  };
  return (
    <>
      <SectionTitle title="Appearance" intro="The browser's own theme and layout." />
      <ThemePicker look={look} onChange={setLook} />
      <Heading>Layout</Heading>
      <div role="radiogroup" aria-label="Layout" className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {LAYOUT_CHOICES.map((l) => (
          <button
            key={l.value}
            type="button"
            role="radio"
            aria-checked={look.layout === l.value}
            title={l.about}
            onClick={() => setLook({ layout: l.value })}
            className="group flex flex-col items-center gap-2 rounded-lg text-sm text-fg-muted hover:text-fg focus-ring aria-checked:font-medium aria-checked:text-fg"
          >
            <Picture layout={l.value} side={look.side} marks={look.marks} on={look.layout === l.value} />
            {l.label}
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3 border-b border-border-subtle pb-3">
        <p className="min-w-0 flex-1 text-xs text-fg-subtle">{LAYOUT_CHOICES.find((l) => l.value === look.layout)?.about}</p>
        <Button size="sm" variant="ghost" icon={<Maximize2 />} onClick={large}>
          See them large
        </Button>
      </div>
      <Row label="Tabs">
        <SegmentedControl<Look["side"]>
          aria-label="Tabs"
          value={look.side}
          onChange={(side) => setLook({ side })}
          segments={[
            { value: "left", label: "Left" },
            { value: "right", label: "Right" },
          ]}
        />
      </Row>
      <Row label="Bookmarks bar">
        <Switch aria-label="Bookmarks bar" checked={look.marks} onChange={(marks) => setLook({ marks })} />
      </Row>
      <Heading>A new tab</Heading>
      {server ? (
        <Row label="Your Today from Promptly" hint="Your day, from your own server, under the search box.">
          <Switch aria-label="Your Today from Promptly" checked={look.today} onChange={(today) => setLook({ today })} />
        </Row>
      ) : null}
      <Row label="Sites" htmlFor="set-newtab-sites">
        <Select<Look["sites"]>
          id="set-newtab-sites"
          aria-label="Sites"
          value={look.sites}
          onChange={(sites) => setLook({ sites })}
          options={[
            { value: "marks", label: "Your bookmarks" },
            { value: "used", label: "The ones you use most" },
            { value: "none", label: "None" },
          ]}
          className="w-56"
        />
      </Row>
      <Heading>On a page</Heading>
      <Row label="When you select text" htmlFor="set-picked" hint="A small bar to ask about it, search it, translate it or save it.">
        <Select<Look["picked"]>
          id="set-picked"
          aria-label="When you select text"
          value={look.picked}
          onChange={(picked) => setLook({ picked })}
          options={[
            { value: "always", label: "Always show the bar" },
            { value: "useful", label: "Only to convert or translate" },
            { value: "never", label: "Never show it" },
          ]}
          className="w-56"
        />
      </Row>
    </>
  );
}

/** A layout in a few strokes: where the tabs are, the address, the bookmarks and the page. */
function Picture({ layout, side, marks, on }: { layout: Layout; side: Look["side"]; marks: boolean; on: boolean }) {
  const [W, H, T] = [128, 80, 34];
  const left = side === "left";
  const tall = layout === "tall";
  const wide = layout === "row" || layout === "side";
  const col = left ? 0 : W - T;
  const main = left ? T : 0;
  const first = 13;
  const second = layout === "rows" ? first + 11 : first;
  const page = second + (marks ? 9 : 0);
  const pad = layout === "side" ? 3 : 0;
  // The tabs begin under what goes over the whole width.
  const top = tall ? 0 : wide && marks ? page : first;
  const bar = (x: number, y: number, w: number, h: number, kind: string, r = h / 2) => <rect x={x} y={y} width={w} height={h} rx={r} className={kind} />;
  const from = tall || layout === "rows" ? main : 0;
  const room = tall || layout === "rows" ? W - T : W;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      aria-hidden
      className={cn(
        "w-full rounded-lg border bg-sidebar transition-[box-shadow,border-color] duration-200",
        on ? "border-accent shadow-[0_0_0_1px_var(--accent)]" : "border-border group-hover:border-border-strong",
      )}
    >
      {tall ? <rect x={col} y={0} width={T} height={H} style={{ fill: "var(--frame)" }} /> : null}
      <rect x={main + pad} y={page} width={W - T - pad * 2} height={H - page - pad} rx={pad ? 3 : 0} className="fill-canvas" />
      {/* The switch. */}
      {tall ? bar(left ? 5 : main + 5, 4, 15, 5, "fill-accent/70", 2) : layout === "row" ? bar(5, 4, 24, 5, "fill-accent/70", 2) : bar(W / 2 - 14, 4, 28, 5, "fill-accent/70", 2)}
      {/* The address. */}
      {layout === "side" ? bar(col + 4, top + 3, T - 8, 5, "fill-muted") : null}
      {layout === "rows" ? bar(main + 5, first + 2, W - T - 10, 6, "fill-muted") : null}
      {layout === "row" ? bar(36, 3.5, W - 58, 6, "fill-muted") : null}
      {tall ? bar(main + (left ? 6 : 25), 3.5, W - T - (left ? 26 : 32), 6, "fill-muted") : null}
      {marks ? [0, 1, 2].map((i) => <g key={i}>{bar(from + 5 + i * (room > 100 ? 18 : 16), second + 2.5, 12, 3, "fill-fg-disabled")}</g>) : null}
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>{bar(col + 4, Math.max(top, tall ? 13 : 0) + (layout === "side" ? 12 : 4) + i * 8, T - 8, 5, i === 1 ? "fill-active" : "fill-hover", 2)}</g>
      ))}
    </svg>
  );
}
