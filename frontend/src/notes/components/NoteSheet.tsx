import type { Note } from "../types";
import { NoteDialog } from "./NoteDialog";

export function NoteSheet({ note, onClose, autoFocus, startWith }: { note: Note; onClose: () => void; onShop: () => void; autoFocus?: "title" | "body" | "list"; startWith?: "record" }) {
  return <NoteDialog note={note} onClose={onClose} autoFocus={autoFocus} startWith={startWith} />;
}
