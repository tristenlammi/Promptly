import { ask } from "@/components/ask/state";
import { useComposerStore } from "@/store/composerStore";

/** Ask what was typed in the box, at once: in the panel beside the page, or,
 *  among the chats, in a new chat there. ``web`` looks it up on the internet
 *  first. The words go to the AI just as they were typed: nothing the box
 *  found goes along. */
export function askInChat(text: string, navigate: (to: string) => void, web = false): void {
  if (/^\/chat(\/|$)/.test(window.location.pathname)) {
    useComposerStore.getState().setAsk({ text, web });
    navigate("/chat?new=1");
  } else ask({ text, web });
}
