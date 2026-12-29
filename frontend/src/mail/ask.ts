import type { AskPage } from "@/components/ask/context";

/** What Mail tells the Ask panel: which email is open, never its words. The server
 *  reads it itself, after checking it's yours. */
export function askMail(open?: { account_id: string; key: string; subject?: string } | null, box?: { id: string; short: string }): AskPage {
  // One mailbox chosen: it's looked in first.
  if (!open && box) return { app: "mail", open: { name: box.short, ref: { kind: "mailbox", id: box.id } }, ideas: ["What's new in this mailbox?", "Who is waiting for an answer from me?"] };
  if (!open) return { app: "mail", ideas: ["Who is waiting for me?", "What bills are due?", "Anything I need to do this week?"] };
  return {
    app: "mail",
    open: { name: open.subject || "This email", ref: { kind: "mail", id: `${open.account_id}/${open.key}` } },
    ideas: ["What do they want from me?", "Write a friendly reply", "Put this in my calendar"],
  };
}
