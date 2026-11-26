import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ProjectsAdminSettings } from "@/api/projects";
// Admin > Projects > Preview address. The card lives with the other admin panels; its tests are here,
// with the rest of the preview's (this folder is one the test runner looks in).
import { PreviewAddressCard, sharesDomain, tidyDomain } from "@/components/admin/ProjectsPanel";

const noop = () => undefined;
const words = (el: ReactElement) => renderToStaticMarkup(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const OFF: ProjectsAdminSettings = { enabled: true, preview_domain: null, preview_problem: null };
const card = (more: Partial<Parameters<typeof PreviewAddressCard>[0]> = {}) => (
  <PreviewAddressCard settings={OFF} typed="" busy={false} tested={null} local={false} onTyped={noop} onSave={noop} onTest={noop} {...more} />
);

describe("the preview address an admin types", () => {
  it("is a wildcard domain, tidied the way the server keeps it", () => {
    expect(tidyDomain("*.preview.example.org")).toBe("*.preview.example.org");
    expect(tidyDomain("  https://*.Preview.Example.org/ ")).toBe("*.preview.example.org");
    expect(tidyDomain("*.pv.example.org:8443")).toBe("*.pv.example.org:8443");
    for (const bad of ["", "preview.example.org", "*.org", "*", "*.*.example.org", "*.exa mple.org", "*.example.org/path", "*.203.0.113.7", "*.-bad.example.org", "javascript:alert(1)"]) expect(tidyDomain(bad)).toBeNull();
  });

  it("is noticed when it is under the same domain as Promptly", () => {
    expect(sharesDomain("ai.example.org", "*.preview.ai.example.org")).toBe(true);
    expect(sharesDomain("ai.example.org", "*.preview.example.org")).toBe(true);
    expect(sharesDomain("example.org", "*.example.org:8443")).toBe(true);
    expect(sharesDomain("ai.example.org", "*.example-previews.net")).toBe(false);
    expect(sharesDomain("ai.example.org", null)).toBe(false);
    // No such thing for this computer or a number.
    expect(sharesDomain("localhost", "*.preview.example.org")).toBe(false);
    expect(sharesDomain("192.168.1.20", "*.1.20")).toBe(false);
  });
});

describe("the Preview address card", () => {
  it("says what it is for, what is set, and what to set up, in plain words", () => {
    const off = words(card());
    expect(off).toContain("Without one a preview is boxed: the app is shown, but it can't save sign-ins or data.");
    expect(off).toContain("Reached at a real address, like now, it needs the setting below.");
    expect(off).toContain("Not set: away from localhost, previews are boxed.");
    for (const step of ["One wildcard DNS record", "One wildcard certificate", "nginx/preview-server.conf.example", "Phones on your home network"]) expect(off).toContain(step);
    expect(words(card({ local: true }))).toContain("You are using Promptly on this computer (localhost), where previews get an address of their own with nothing to set.");
    const on = words(card({ settings: { ...OFF, preview_domain: "*.preview.example.org" }, typed: "*.preview.example.org" }));
    expect(on).toContain("Set: each preview is shown at its own name under preview.example.org.");
    expect(on).toContain("*.preview.example.org"); // the steps use the name that was typed
    expect(off.toLowerCase()).not.toMatch(/origin|subdomain|sandbox|csp\b/);
  });

  it("says what a test found, and why the server refuses when it does", () => {
    expect(words(card({ tested: { ok: false, words: "A name under preview.example.org did not reach this Promptly over https." } }))).toContain("did not reach this Promptly over https.");
    const html = renderToStaticMarkup(card({ tested: { ok: true, words: "It works." } }));
    expect(html).toContain('data-ok="true"');
    expect(words(card({ settings: { ...OFF, preview_problem: "Promptly's own sign-in cookie is set for the whole of example.org." } }))).toContain("Promptly's own sign-in cookie is set for the whole of example.org.");
  });

  it("warns, without refusing, when previews would share Promptly's own domain", () => {
    const shared = renderToStaticMarkup(card({ host: "ai.example.org", typed: "*.preview.example.org" }));
    expect(shared).toContain('data-testid="preview-domain-shared"');
    expect(words(card({ host: "ai.example.org", typed: "*.preview.example.org" }))).toContain("a script in a previewed app could set cookies for the whole domain");
    expect(renderToStaticMarkup(card({ host: "ai.example.org", typed: "*.example-previews.net" }))).not.toContain("preview-domain-shared");
    expect(renderToStaticMarkup(card({ host: "localhost", typed: "*.preview.example.org" }))).not.toContain("preview-domain-shared");
  });
});
