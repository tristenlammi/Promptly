import { registerActions } from "@/lib/keys";

/** The sidebar's own actions. Their chords can be changed in Settings. */
export const SIDEBAR_ACTIONS = {
  search: "sidebar.search",
  nextThread: "sidebar.nextThread",
  prevThread: "sidebar.prevThread",
  nextNeedsYou: "sidebar.nextNeedsYou",
  addProject: "sidebar.addProject",
} as const;

registerActions([
  { id: SIDEBAR_ACTIONS.search, title: "Search chats", defaultChord: "mod+alt+f", group: "Sidebar" },
  { id: SIDEBAR_ACTIONS.nextThread, title: "Next chat", defaultChord: "alt+arrowdown", group: "Sidebar" },
  { id: SIDEBAR_ACTIONS.prevThread, title: "Previous chat", defaultChord: "alt+arrowup", group: "Sidebar" },
  { id: SIDEBAR_ACTIONS.nextNeedsYou, title: "Next chat that needs you", defaultChord: "alt+shift+arrowdown", group: "Sidebar" },
  { id: SIDEBAR_ACTIONS.addProject, title: "Add a project", group: "Sidebar" },
]);
