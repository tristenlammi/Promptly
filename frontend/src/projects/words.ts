import type { Why } from "./connection";

/** What to tell the person when their computer can't be reached, and what a button may do about it. */
export function sayWhy(why: Why, computer: string): { title: string; text: string; again: string | null } {
  switch (why) {
    case "off":
      return { title: `Projects are turned off on ${computer}`, text: "Turn them on there, in Promptly Projects: Settings, General.", again: "Try again" };
    case "denied":
      return { title: "The answer was no", text: `Somebody at ${computer} chose not to let this device in, or nobody answered. You can ask again in about ten minutes.`, again: "Ask again" };
    case "later":
      return { title: "Not just now", text: `${computer} is asking about another device, or said no a moment ago. Try again in a few minutes.`, again: "Try again" };
    case "removed":
      return { title: "This device was removed", text: `It was taken off the list on ${computer}. To open your projects here again, somebody has to allow it there.`, again: "Ask again" };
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
      return { title: `${computer} isn't connected`, text: "Its projects open here as soon as it is on, awake and running Promptly Projects.", again: "Try again" };
  }
}
