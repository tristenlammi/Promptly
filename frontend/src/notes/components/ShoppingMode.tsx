import type { Note } from "../types";

export function ShoppingMode({ note, onClose }: { note: Note; onClose: () => void }) {
  return <button type="button" onClick={onClose}>{note.title}</button>;
}
