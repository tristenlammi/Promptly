import { setLayout } from "@/app/layout";
import { useAround } from "@/app/looks";
import { navigate } from "@/app/router";
import { boot } from "@/boot";
import { setAway, setPlace } from "@/lib/away";
import { SocketEngine } from "@/lib/engine";
import { coloursOf } from "@/lib/palette";
import { FrameSocket, listenToPromptly } from "@/lib/engine/frame";

/** Projects on another device, in a frame of the person's Promptly. See `lib/engine/frame.ts`. */

setAway(true);
const html = document.documentElement;
const asked = new URLSearchParams(window.location.search);
setPlace(asked.get("bare") === "1", asked.get("on")?.slice(0, 60) || null);
html.dataset.theme = asked.get("theme") === "dark" ? "dark" : "light";

const engine = new SocketEngine("promptly:", { WebSocketImpl: FrameSocket as unknown as typeof WebSocket });
listenToPromptly({
  wake: () => engine.connect(),
  thread: (threadId) => navigate({ name: "thread", threadId }),
  project: (projectId) => navigate({ name: "project", projectId }),
  around: ({ sidebar, colours }) => {
    if (typeof sidebar === "boolean") setLayout({ sidebarOpen: sidebar });
    if (colours) useAround.setState({ colours: coloursOf(colours) });
  },
  theme: (theme) => {
    html.dataset.theme = theme;
  },
});
boot(engine);
