import { create } from "zustand";

/** The one box (Ctrl+K, and "Ask or find anything" in the dock): anything can
 *  open it. */
interface UIState {
  searchPaletteOpen: boolean;
  openSearchPalette: () => void;
  closeSearchPalette: () => void;
}

export const useUIStore = create<UIState>((set) => ({
  searchPaletteOpen: false,
  openSearchPalette: () => set({ searchPaletteOpen: true }),
  closeSearchPalette: () => set({ searchPaletteOpen: false }),
}));
