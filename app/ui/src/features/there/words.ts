/** Why this computer is not let in there, or not yet, and what a button may do about it. */
export function sayWhy(why: string, name: string): { title: string; text: string; again: string } {
  switch (why) {
    case "denied":
      return { title: "The answer was no", text: "Somebody chose not to let this computer in, or nobody answered. You can ask again in about ten minutes.", again: "Ask again" };
    case "later":
      return { title: "Not just now", text: `${name} is asking about another device, or said no a moment ago. Try again in a few minutes.`, again: "Try again" };
    case "old":
      return { title: `Update Promptly on ${name}`, text: "The app there is too old to be opened from another computer. It updates from its Settings.", again: "Try again" };
    case "off":
      return { title: `Projects are not shared on ${name}`, text: "Turn on “Open these projects in Promptly” there, in the Promptly app: Settings, General.", again: "Try again" };
    case "busy":
      return { title: "Open in too many places", text: `The projects on ${name} are open in as many windows as it takes. Close one, then try again.`, again: "Try again" };
    case "proof":
      return { title: `${name} could not be recognised`, text: "What it answered does not fit together. Try again; if it stays like this, disconnect it from your account and connect it anew.", again: "Try again" };
    default:
      return { title: `${name} can't be reached`, text: "It has to be on, awake and running the Promptly app.", again: "Try again" };
  }
}

/** "since 6:10 pm", "since Tuesday", "since 4 March". */
export function since(at: number, now = Date.now()): string {
  if (!at) return "";
  const d = new Date(at);
  if (d.toDateString() === new Date(now).toDateString()) return ` since ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  if (now - at < 6 * 86_400_000) return ` since ${d.toLocaleDateString([], { weekday: "long" })}`;
  return ` since ${d.toLocaleDateString([], { day: "numeric", month: "long" })}`;
}
