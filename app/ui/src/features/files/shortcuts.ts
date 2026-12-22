import { registerActions } from "@/lib/keys";

/** Shortcuts of the Files panel. They act only while focus is inside the panel. */
registerActions([
  { id: "files.find", title: "Find in the file or the thread", defaultChord: "mod+f", group: "Files" },
  { id: "files.goToLine", title: "Go to line", defaultChord: "mod+g", group: "Files" },
  { id: "files.save", title: "Save file", defaultChord: "mod+s", group: "Files" },
]);
