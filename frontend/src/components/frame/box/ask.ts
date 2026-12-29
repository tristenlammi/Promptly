import { useComposerStore } from "@/store/composerStore";

/** Ask in a new chat, at once. ``web`` looks it up on the internet first. The
 *  words go to the AI just as they were typed: nothing the box found goes
 *  along. (Later this is where the shared Ask beside the page comes in.) */
export function askInChat(text: string, navigate: (to: string) => void, web = false): void {
  useComposerStore.getState().setAsk({ text, web });
  navigate("/chat?new=1");
}
