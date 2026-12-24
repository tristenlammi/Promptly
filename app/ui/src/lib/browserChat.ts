import type { Thread } from "@/protocol";

/** The engine keeps the chats of the browser side in a project of this id, which no list shows. */
export const BROWSER_PROJECT = "browser";

export const isBrowserChat = (t: Pick<Thread, "project_id"> | null | undefined): boolean => t?.project_id === BROWSER_PROJECT;

/** How the page a message was sent from starts in it, for the agent. The timeline folds it. */
export const PAGE_BLOCK = "[Page in the browser";
/** How the app's own word to an agent starts. */
export const APP_NOTE = "[From the app, not the person.";
