// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { withoutQuoted, withoutQuotedText } from "./quoted";

const QUOTE = '<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">';

describe("withoutQuoted", () => {
  it("folds what Promptly's own replies quote", () => {
    const html = `<p>I don't think we'll be building.</p><p>Regards, T</p><br><br><div>On Fri 18 Dec 2026 at 05:19, Admin &lt;admin@example.com&gt; wrote:</div>${QUOTE}<div>Hi T,</div><div>Thanks for your email.</div></blockquote>`;
    const out = withoutQuoted(html, "Re: Roof")!;
    expect(out).toContain("Regards, T");
    expect(out).not.toContain("wrote:");
    expect(out).not.toContain("Thanks for your email");
    expect(out).not.toMatch(/<br>\s*$/);
  });

  it("folds a Gmail reply, cutting at the first of several nested quotes", () => {
    const html =
      `<div dir="ltr">Sounds good.</div><br><div><div dir="ltr">On Thu, 17 Dec 2026 at 18:22, Someone &lt;<a href="mailto:s@example.com">s@example.com</a>&gt; wrote:<br></div>` +
      `${QUOTE}<div>Hi Ryan,</div><div><div>On Wed, 16 Dec 2026 at 09:00, Ryan &lt;r@example.com&gt; wrote:</div>${QUOTE}first</blockquote></div></blockquote></div>`;
    const out = withoutQuoted(html, "Re: Roof")!;
    expect(out).toContain("Sounds good.");
    expect(out).not.toContain("Hi Ryan");
    expect(out).not.toContain("first");
  });

  it("folds an Outlook reply from its rule and From/Sent/Subject block", () => {
    const html =
      `<div><p>Yes, Tuesday works.</p><p>Sam</p></div><hr><div><p><b>From:</b> A Person &lt;a@example.com&gt;<br><b>Sent:</b> Monday, 14 December 2026 9:00 AM<br><b>To:</b> Sam<br><b>Subject:</b> Tuesday?</p></div><div><p>Does Tuesday work?</p></div>`;
    const out = withoutQuoted(html, "RE: Tuesday?")!;
    expect(out).toContain("Tuesday works");
    expect(out).not.toContain("Does Tuesday work?");
    expect(out).not.toContain("<hr>");
  });

  it("folds a quote block that ends the email with nothing announcing it", () => {
    const out = withoutQuoted(`<div>Agreed.</div>${QUOTE}the earlier email</blockquote>`, "Re: x")!;
    expect(out).toContain("Agreed.");
    expect(out).not.toContain("earlier email");
  });

  it("leaves alone an email with no quote", () => {
    expect(withoutQuoted("<p>Hello</p><p>From: the team, with love</p>", "Hi")).toBeNull();
    expect(withoutQuoted("<p>As she wrote: be kind.</p>", "Hi")).toBeNull();
  });

  it("leaves a forward whole", () => {
    const body = `<div>See below.</div><br>---------- Forwarded message ----------<br>From: A<br>Date: Mon<br>Subject: x<br><br><div>On Mon, B wrote:</div>${QUOTE}old</blockquote>`;
    expect(withoutQuoted(body, "Fwd: x")).toBeNull();
    expect(withoutQuoted(body, "x")).toBeNull();
  });

  it("leaves alone an email that is nothing but a quote", () => {
    expect(withoutQuoted(`<div>On Mon, 14 Dec 2026, B wrote:</div>${QUOTE}old</blockquote>`, "Re: x")).toBeNull();
    expect(withoutQuoted(`${QUOTE}old</blockquote>`, "Re: x")).toBeNull();
  });

  it("keeps a block quote in the middle of an email", () => {
    expect(withoutQuoted(`<p>You said:</p>${QUOTE}this</blockquote><p>and I disagree.</p>`, "Re: x")).toBeNull();
  });
});

describe("withoutQuotedText", () => {
  it("folds the quoted lines and the line that announces them", () => {
    expect(withoutQuotedText("Sounds good.\n\nOn Thu, 17 Dec 2026 at 18:22, Someone <s@example.com> wrote:\n> Hi\n> there", "Re: x")).toBe("Sounds good.");
  });

  it("copes with the announcing line wrapped onto two lines", () => {
    expect(withoutQuotedText("Yes.\n\nOn Thu, 17 Dec 2026 at 18:22, Someone With A Long Name <s@example.com>\nwrote:\n\n> Hi", "Re: x")).toBe("Yes.");
  });

  it("leaves answers written between the quoted lines", () => {
    expect(withoutQuotedText("Hi,\n\n> Can you come Tuesday?\nYes.\n> And Wednesday?\nNo.", "Re: x")).toBeNull();
  });

  it("leaves forwards, plain emails and emails that are all quote", () => {
    expect(withoutQuotedText("See below\n\n> old", "Fwd: x")).toBeNull();
    expect(withoutQuotedText("Just a note.", "x")).toBeNull();
    expect(withoutQuotedText("> old\n> lines", "Re: x")).toBeNull();
  });
});
