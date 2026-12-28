import type { Why } from "./connection";

/** What to tell the person when their computer can't be reached, and what a button may do about it. */
export function sayWhy(why: Why, computer: string): { title: string; text: string; again: string | null } {
  switch (why) {
    case "off":
      return { title: `Projects are turned off on ${computer}`, text: "Turn on “Open these projects in Promptly” there, in the Promptly app: Settings, General.", again: "Try again" };
    case "denied":
      return { title: "The answer was no", text: `Somebody chose not to let this device in, or nobody answered. You can ask again in about ten minutes.`, again: "Ask again" };
    case "later":
      return { title: "Not just now", text: `${computer} is asking about another device, or said no a moment ago. Try again in a few minutes.`, again: "Try again" };
    case "removed":
      return { title: "This device was removed", text: `It was taken off the list on ${computer}, so it has to be let in again.`, again: "Ask again" };
    case "unknown":
      return { title: `Open the projects on ${computer}?`, text: "Only if you know it as your computer. You may be asked to say yes there, or on a device you already use.", again: "Open them" };
    case "proof":
      return { title: "This device could not be recognised", text: `${computer} did not accept what this device sent to prove itself. Try again.`, again: "Try again" };
    case "busy":
      return { title: "Open in too many places", text: `The projects on ${computer} are open in as many windows as it takes. Close one, then try again.`, again: "Try again" };
    case "signed_out":
      return { title: "You are signed out", text: "Load the page again and sign in to Promptly.", again: null };
    case "insecure":
      return {
        title: "This browser can't be recognised",
        text: "Projects opens only over https, and in a window that may keep a key for this device. Open Promptly at its https address, and not in a private window.",
        again: null,
      };
    default:
      return { title: `${computer} isn't connected`, text: "Its projects open here as soon as it is on, awake and running the Promptly app.", again: "Try again" };
  }
}

/** " since 6:10 pm", " since Tuesday", " since 4 March". */
export function since(at: number, now = Date.now()): string {
  if (!at) return "";
  const d = new Date(at);
  if (d.toDateString() === new Date(now).toDateString()) return ` since ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  if (now - at < 6 * 86_400_000) return ` since ${d.toLocaleDateString([], { weekday: "long" })}`;
  return ` since ${d.toLocaleDateString([], { day: "numeric", month: "long" })}`;
}

/** "now", "5m", "3h", "2d", "4 Mar". */
export function ago(ms: number, now = Date.now()): string {
  const m = Math.round((now - ms) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.round(m / 60)}h`;
  if (m < 7 * 24 * 60) return `${Math.round(m / 60 / 24)}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
