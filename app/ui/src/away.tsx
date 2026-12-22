import { navigate } from "@/app/router";
import { boot } from "@/boot";
import { setAway } from "@/lib/away";
import { SocketEngine } from "@/lib/engine";
import { FrameSocket, listenToPromptly } from "@/lib/engine/frame";

/** Projects on another device, in a frame of the person's Promptly. See `lib/engine/frame.ts`. */

setAway(true);
const html = document.documentElement;
html.dataset.theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";

const engine = new SocketEngine("promptly:", { WebSocketImpl: FrameSocket as unknown as typeof WebSocket });
listenToPromptly({
  wake: () => engine.connect(),
  thread: (threadId) => navigate({ name: "thread", threadId }),
  theme: (theme) => {
    html.dataset.theme = theme;
  },
});
boot(engine);
