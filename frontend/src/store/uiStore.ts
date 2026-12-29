import { create } from "zustand";

/** The one box (Ctrl+K, and "Ask or find anything" in the dock): anything can
 *  open it. */
interface UIState {
  boxOpen: boolean;
  /** What is in it already: "add task ". */
  boxText: string;
  openBox: (text?: string) => void;
  closeBox: () => void;
}

export const useUIStore = create<UIState>((set) => ({
  boxOpen: false,
  boxText: "",
  openBox: (text = "") => set({ boxOpen: true, boxText: text }),
  closeBox: () => set({ boxOpen: false }),
}));
