import { create } from "zustand";

/** The History page and "Clear browsing data", which are opened from several places. */
export const useHistory = create<{ open: boolean; clearing: boolean; /** Counts up when something was cleared. */ cleared: number }>(() => ({ open: false, clearing: false, cleared: 0 }));

export const toggleHistory = () => {
  const open = !useHistory.getState().open;
  if (open) window.focus();
  useHistory.setState({ open });
};

export const openClear = () => {
  window.focus();
  useHistory.setState({ clearing: true });
};
