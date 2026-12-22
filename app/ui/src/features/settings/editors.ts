/** The editors `files.open` knows by name, as `Settings.editor` values. */
export const KNOWN_EDITORS: { value: string; label: string }[] = [
  { value: "vscode", label: "VS Code" },
  { value: "cursor", label: "Cursor" },
  { value: "windsurf", label: "Windsurf" },
  { value: "zed", label: "Zed" },
  { value: "sublime", label: "Sublime Text" },
  { value: "idea", label: "IntelliJ IDEA (JetBrains)" },
  { value: "webstorm", label: "WebStorm (JetBrains)" },
];

export const CUSTOM_EDITOR = "custom";

/** Which select entry a saved `editor` value shows as. */
export function editorChoice(editor: string | null | undefined): string | undefined {
  if (!editor) return undefined;
  return KNOWN_EDITORS.some((e) => e.value === editor) ? editor : CUSTOM_EDITOR;
}
