import { Monitor, Moon, Sun } from "lucide-react";
import { SegmentedControl, Select } from "@/components/ui";
import { updateSettings, useSettings, useUiSetting } from "@/stores";
import { Row, SectionTitle } from "./ui";

type Theme = "system" | "light" | "dark";
export type DiffMode = "unified" | "split";

/** Where the other features read these two: `Settings.ui.appearance.codeFontSize` and `.diffMode`. */
export const DEFAULT_CODE_FONT_SIZE = 13;
export const CODE_FONT_SIZES = [11, 12, 13, 14, 15, 16];

const SAMPLE = `function greet(name: string) {\n  return \`Hello, \${name}!\`;\n}`;

export function AppearanceSection() {
  const s = useSettings();
  if (!s) return null;
  const theme = (["system", "light", "dark"].includes(s.theme) ? s.theme : "system") as Theme;
  return (
    <>
      <SectionTitle title="Appearance" intro="The whole window changes as you choose." />
      <Row label="Theme" hint='"System" follows your computer, day and night.'>
        <SegmentedControl<Theme>
          aria-label="Theme"
          value={theme}
          onChange={(v) => void updateSettings({ theme: v })}
          segments={[
            { value: "system", label: "System", icon: <Monitor /> },
            { value: "light", label: "Light", icon: <Sun /> },
            { value: "dark", label: "Dark", icon: <Moon /> },
          ]}
        />
      </Row>
    </>
  );
}

/** How code is shown in Projects. */
export function ProjectsAppearance() {
  const fontSize = useUiSetting<number>("appearance.codeFontSize", DEFAULT_CODE_FONT_SIZE);
  const diffMode = useUiSetting<DiffMode>("appearance.diffMode", "unified");
  return (
    <>
      <SectionTitle title="Appearance" intro="How code is shown in your projects." />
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
