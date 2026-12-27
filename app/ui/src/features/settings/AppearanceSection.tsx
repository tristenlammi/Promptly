import { Monitor, Moon, Sun } from "lucide-react";
import { Button, SegmentedControl, Select } from "@/components/ui";
import { useProjectsLook } from "@/app/looks";
import { navigate } from "@/app/router";
import { THEMES, threeOf, type Colours } from "@/lib/palette";
import { useResolvedTheme } from "@/app/ThemeController";
import { useWebStore } from "@/features/browser/store";
import { usePromptlyStore, useProjectsOn } from "@/features/promptly/store";
import { updateSettings, useSettings, useUiSetting } from "@/stores";
import { ThemePicker } from "./ThemePicker";
import { Heading, Row, SectionTitle } from "./ui";

type Theme = "system" | "light" | "dark";
export type DiffMode = "unified" | "split";

/** Where the other features read these two: `Settings.ui.appearance.codeFontSize` and `.diffMode`. */
export const DEFAULT_CODE_FONT_SIZE = 13;
export const CODE_FONT_SIZES = [11, 12, 13, 14, 15, 16];

const SAMPLE = `function greet(name: string) {\n  return \`Hello, \${name}!\`;\n}`;

export function AppearanceSection() {
  const s = useSettings();
  const browser = useWebStore((w) => !!w.state);
  const look = useWebStore((w) => w.look.colours);
  const [mine] = useProjectsLook();
  const projects = useProjectsOn();
  const promptly = usePromptlyStore((p) => p.state !== null);
  if (!s) return null;
  const theme = (["system", "light", "dark"].includes(s.theme) ? s.theme : "system") as Theme;
  return (
    <>
      <SectionTitle title="Appearance" intro="Light or dark for the whole app. Each part has its own theme." />
      <Row label="Light or dark" hint='"System" follows your computer, day and night.'>
        <SegmentedControl<Theme>
          aria-label="Light or dark"
          value={theme}
          onChange={(v) => void updateSettings({ theme: v })}
          segments={[
            { value: "system", label: "System", icon: <Monitor /> },
            { value: "light", label: "Light", icon: <Sun /> },
            { value: "dark", label: "Dark", icon: <Moon /> },
          ]}
        />
      </Row>
      <Heading>Themes</Heading>
      {browser ? <Side name="Browser" colours={look} onOpen={() => navigate({ name: "settings", section: "browser-look" })} /> : null}
      {projects ? <Side name="Projects" colours={mine.colours} onOpen={() => navigate({ name: "settings", section: "projects-look" })} /> : null}
      {promptly ? <p className="py-3 text-sm text-fg-muted">Promptly's theme is chosen in Promptly, from the menu under your name. It's the same on your phone and on the web.</p> : null}
    </>
  );
}

/** Which theme a side has, and the way to change it. */
function Side({ name, colours, onOpen }: { name: string; colours: Colours; onOpen: () => void }) {
  const c = threeOf(colours, useResolvedTheme());
  const called = colours.name === "own" ? "Your own" : (THEMES.find((t) => t.id === colours.name)?.label ?? "Promptly");
  return (
    <Row label={name} hint={called}>
      <div className="flex items-center gap-3">
      <span aria-hidden className="flex overflow-hidden rounded-full border border-border">
        {[c.frame, c.panel, c.accent].map((v, i) => (
          <span key={i} className="h-4 w-4" style={{ background: v }} />
        ))}
      </span>
      <Button size="sm" onClick={onOpen}>
        Change
      </Button>
      </div>
    </Row>
  );
}

/** How code is shown in Projects. */
export function ProjectsAppearance() {
  const fontSize = useUiSetting<number>("appearance.codeFontSize", DEFAULT_CODE_FONT_SIZE);
  const diffMode = useUiSetting<DiffMode>("appearance.diffMode", "unified");
  const [look, setLook] = useProjectsLook();
  return (
    <>
      <SectionTitle title="Appearance" intro="The theme of Projects, and how code is shown in it." />
      <ThemePicker look={look} onChange={setLook} />
      <Heading>Code</Heading>
      <Row label="Code font size" htmlFor="set-code-size" hint="For code in messages, files and diffs.">
        <Select
          id="set-code-size"
          aria-label="Code font size"
          value={String(fontSize)}
          onChange={(v) => void updateSettings({ ui: { appearance: { codeFontSize: Number(v) } } })}
          options={CODE_FONT_SIZES.map((n) => ({ value: String(n), label: `${n} px` }))}
          className="w-24"
        />
      </Row>
      <pre
        aria-label="Code font preview"
        className="my-3 overflow-x-auto rounded-md border border-border bg-subtle px-3 py-2 font-mono text-fg"
        style={{ fontSize }}
      >
        {SAMPLE}
      </pre>
      <Row label="Show changes as" hint="How a diff is laid out when you first open it.">
        <SegmentedControl<DiffMode>
          aria-label="Diff layout"
          value={diffMode}
          onChange={(v) => void updateSettings({ ui: { appearance: { diffMode: v } } })}
          segments={[
            { value: "unified", label: "One column" },
            { value: "split", label: "Side by side" },
          ]}
        />
      </Row>
    </>
  );
}
