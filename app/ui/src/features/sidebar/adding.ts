import { create } from "zustand";
import { toast } from "@/components/ui/Toast";
import { errorMessage } from "@/lib/engine/types";
import { addProject, hasFolderDialog, pickFolder } from "./ops";

/** Whether the dialog that asks for a folder's path is open: only where the system has none. */
export const useAddingStore = create<{ open: boolean }>(() => ({ open: false }));

/** "Add project", from wherever it is asked: the system's folder dialog, or one of our own. */
export async function startAddProject(): Promise<void> {
  if (!hasFolderDialog()) {
    useAddingStore.setState({ open: true });
    return;
  }
  const path = await pickFolder();
  if (!path) return;
  try {
    await addProject(path);
  } catch (e) {
    toast.error("Couldn't add the folder", { description: errorMessage(e) });
  }
}
