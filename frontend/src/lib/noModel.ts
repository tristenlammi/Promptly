import { useAuthStore } from "@/store/authStore";

/** Nothing here can answer yet, said the same way everywhere: whom to ask, or
 *  for an admin where to go. (As a block with a button: ``NoModel``.) */
export function noModelWords(): string {
  return useAuthStore.getState().user?.role === "admin"
    ? "Promptly's AI isn't set up yet. Add one in Settings, This Promptly, Models."
    : "Promptly's AI isn't set up yet. Ask whoever looks after this Promptly.";
}
