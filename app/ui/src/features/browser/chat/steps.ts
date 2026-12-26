/** The tools an agent has for the person's own tabs, by the names of the servers that give them. */
const SERVERS = ["promptly", "tabs"];

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const cut = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return cut(url, 40);
  }
};

/** Something in the person's Promptly apps. */
function appStep(tool: string, out: string, say: (now: string, then: string) => string): string {
  const place = tool.startsWith("calendar_") ? "your calendar" : tool.includes("note") ? "your notes" : "your apps";
  if (!["use_item", "calendar_add_event", "calendar_change_event", "add_to_note", "tick_note_items"].includes(tool)) return say(`Looking in ${place}`, `Looked in ${place}`);
  const file = /— in ([^\n]+?) \([^()\n]*\)\.$/m.exec(out)?.[1];
  return say(`Saving to ${place}`, out.includes("Saved in the person's Promptly.") ? `Saved to ${file ? cut(file, 40) : place}` : `Asked to save to ${place}`);
}

/** What a step in the browser was, in words. Null for any other tool. */
export function browserStep(k: { server?: string | null; name: string; input: unknown; output?: string | null }, running: boolean): string | null {
  if (!k.server || !SERVERS.includes(k.server)) return null;
  const i = (k.input && typeof k.input === "object" ? k.input : {}) as Record<string, unknown>;
  const out = k.output ?? "";
  const what = /(?:Clicked|Filled in) "([^"\n]*)"/.exec(out)?.[1];
  const page = /^Tab \d+: (.+)$/m.exec(out)?.[1];
  const say = (now: string, then: string) => (running ? now : then);
  switch (k.name) {
    case "tabs":
      return say("Looking at its tabs", "Looked at its tabs");
    case "open":
      return say(`Opening ${host(str(i.url))}`, `Opened ${host(str(i.url))}`);
    case "read":
      if (str(i.find)) return say(`Looking for "${cut(str(i.find), 40)}"`, `Looked for "${cut(str(i.find), 40)}"${page ? ` on ${cut(page, 40)}` : ""}`);
      return say("Reading the page", `Read ${page ? cut(page) : "the page"}`);
    case "look":
      return say("Looking at the page", "Looked at the page");
    case "click":
      return say("Clicking", what ? `Clicked "${cut(what)}"` : "Clicked on the page");
    case "type":
      return say("Typing", what ? `Filled in "${cut(what)}"` : "Typed on the page");
    case "scroll":
      return say("Scrolling", "Scrolled");
    case "back":
      return say("Going back", "Went back");
    case "wait":
      return say("Waiting for the page", "Waited for the page");
    case "beside":
      return say("Putting pages side by side", "Put pages side by side");
    case "close":
      return say("Closing a tab", "Closed a tab");
    case "ask_person":
      return say("Waiting for you", "Asked you");
    case "fill_details":
      return say("Asking to fill in your details", "Asked to fill in your details");
    case "save_recipe":
      return say("Saving the recipe", /\bSaved "/.test(out) ? `Saved ${cut(/\bSaved "([^"\n]*)"/.exec(out)?.[1] || "it")} in Recipes` : "Looked for the recipe");
    case "save": {
      const to = { note: "Notes", document: "Files", pdf: "Files", project: "the project" }[str(i.what)] ?? "Promptly";
      return say(`Saving to ${to}`, /\bSaved (?:"|for )/.test(out) ? `Saved to ${to}` : `Tried to save to ${to}`);
    }
    case "apps":
      return appStep(str(i.tool), out, say);
    default:
      return null;
  }
}
