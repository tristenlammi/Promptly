import type { ReactNode } from "react";
import type { Plugin } from "@/protocol";
import { plural } from "@/lib/format";

/** How a plugin stands, in a few quiet words. */
export function standing(p: Plugin): { text: string; tone: "plain" | "wait" | "bad" } {
  if (!p.on) return { text: "Off", tone: "plain" };
  switch (p.status) {
    case "connecting":
      return { text: "Connecting…", tone: "plain" };
    case "needs_sign_in":
      return { text: p.signed_in ? "Sign in again to go on using it" : "Sign in to finish", tone: "wait" };
    case "failed":
      return { text: p.trouble || "Not answering", tone: "bad" };
    default: {
      const n = p.projects.length;
      const where = p.everywhere ? (n ? `all projects but ${n}` : "every project") : plural(n, "project", "projects");
      return { text: `${plural(p.tools.length, "tool", "tools")} · ${where}`, tone: "plain" };
    }
  }
}

/** An address where what is sent can be read on its way: not https, and not this computer. */
export const inTheClear = (address: string): boolean => /^\s*http:\/\//i.test(address) && !/^\s*http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|\s*$)/i.test(address);

/** Text with `code` in it. */
export function withCode(text: string): ReactNode[] {
  return text.split("`").map((part, i) =>
    i % 2 ? (
      <code key={i} className="select-all rounded-sm bg-muted px-1 py-px font-mono text-xs text-fg">
        {part}
      </code>
    ) : (
      part
    ),
  );
}

/** A tool's name for people: its own title, or its name with spaces. */
export const toolLabel = (t: { name: string; title?: string | null }): string => {
  if (t.title) return t.title;
  const words = t.name.replace(/[_\-./]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : t.name;
};
