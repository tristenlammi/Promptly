/*
 * FEATURE SLOT: files. The export `FilesPanel({ workspace })` stays; the panel is in FilesPanel.tsx.
 * Importing this module also registers the `files.openFile` command (see commands.ts).
 */
export { FilesPanel } from "./FilesPanel";
export { openFileAt, type OpenFileArgs } from "./commands";
