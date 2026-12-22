import { registerActions } from "./registry";

/**
 * The frame's own actions. A feature declares its own with `registerActions` in its folder
 * (ids prefixed with the feature's name: "composer.send", "timeline.jumpToEnd").
 */
export const APP_ACTIONS = {
  palette: "palette.open",
  toggleSidebar: "app.toggleSidebar",
  toggleRightPanel: "app.toggleRightPanel",
  toggleTerminal: "app.toggleTerminal",
  newThread: "thread.new",
  settings: "app.settings",
  showChanges: "panel.changes",
  showFiles: "panel.files",
  showGit: "panel.git",
  showPreview: "panel.preview",
  showSide: "panel.side",
  showTeam: "panel.team",
  showIssues: "panel.issues",
  showJobs: "panel.jobs",
  showOverview: "panel.overview",
} as const;

registerActions([
  { id: APP_ACTIONS.palette, title: "Command palette", defaultChord: "mod+k", group: "General" },
  { id: APP_ACTIONS.toggleSidebar, title: "Toggle sidebar", defaultChord: "mod+b", group: "View" },
  { id: APP_ACTIONS.toggleRightPanel, title: "Toggle side panel", defaultChord: "mod+alt+b", group: "View" },
  { id: APP_ACTIONS.toggleTerminal, title: "Toggle terminal", defaultChord: "mod+j", group: "View", inTerminal: true },
  { id: APP_ACTIONS.newThread, title: "New thread…", defaultChord: "mod+n", group: "Thread" },
  { id: APP_ACTIONS.settings, title: "Open settings", defaultChord: "mod+,", group: "General" },
  { id: APP_ACTIONS.showChanges, title: "Show changes", defaultChord: "mod+shift+1", group: "View" },
  { id: APP_ACTIONS.showFiles, title: "Show files", defaultChord: "mod+shift+2", group: "View" },
  { id: APP_ACTIONS.showGit, title: "Show git", defaultChord: "mod+shift+3", group: "View" },
  { id: APP_ACTIONS.showPreview, title: "Show preview", defaultChord: "mod+shift+4", group: "View" },
  { id: APP_ACTIONS.showSide, title: "Show Ask", defaultChord: "mod+shift+5", group: "View" },
  { id: APP_ACTIONS.showTeam, title: "Show the team", defaultChord: "mod+shift+6", group: "View" },
  { id: APP_ACTIONS.showIssues, title: "Show issues", defaultChord: "mod+shift+7", group: "View" },
  { id: APP_ACTIONS.showOverview, title: "Show the project overview", defaultChord: "mod+shift+8", group: "View" },
  { id: APP_ACTIONS.showJobs, title: "Show repeat jobs", defaultChord: "mod+shift+9", group: "View" },
]);
