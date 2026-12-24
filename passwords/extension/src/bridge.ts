// The page that stands between the extension and the desktop app (toapp.ts). It's never seen, and
// holds nothing: a question from the extension goes to the app, and the app's answer back. The app
// puts `toPromptly` here and calls `fromPromptly`, both from outside the page.
import { ext } from "./rpc";
import { mayAsk } from "./toapp";

type Said = { here?: true; pp?: number; r?: unknown; tell?: unknown };
const page = window as unknown as { toPromptly?: (text: string) => void; fromPromptly: (m: Said) => void };

const waiting = new Map<number, (r: unknown) => void>();
/** Asked before the app was listening. */
let early: string[] = [];
let last = 0;

ext.runtime.onMessage.addListener((m: { t?: unknown }, sender, reply) => {
  if (typeof m?.t !== "string" || !m.t.startsWith("app:") || !mayAsk(sender)) return false;
  waiting.set(++last, reply);
  const text = JSON.stringify({ pp: last, m });
  if (page.toPromptly) page.toPromptly(text);
  else early.push(text);
  return true;
});

page.fromPromptly = (d) => {
  if (d.here) {
    for (const text of early) page.toPromptly?.(text);
    early = [];
    void ext.runtime.sendMessage({ t: "appReady" }).catch(() => undefined);
  } else if (typeof d.pp === "number") {
    waiting.get(d.pp)?.(d.r);
    waiting.delete(d.pp);
  } else if (d.tell) void ext.runtime.sendMessage(d.tell).catch(() => undefined);
};
