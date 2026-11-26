import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import type { Computer, Project } from "@/api/projects";
import { BUILT_IN_APPS, visibleBuiltInApps } from "@/items/builtInApps";

import { MoveForm, whyNotMove } from "./move";
import { ComputerList, ConnectForm, FolderChooser, NewProjectForm, NotAvailable, ProjectList, whatIsMissing, type NewProjectDraft } from "./views";
import { codeIsWhole, computerLine, dollarsToMicros, money, nameFromFolder, platformName, spendLine, spendPercent, tidyCode } from "./words";

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);
/** Whether the form's own button (Continue, Create project) is switched off. */
const submitOff = (html: string) => {
  const tag = (html.match(/<button[^>]*>/g) ?? []).find((b) => b.includes('type="submit"'));
  if (!tag) throw new Error("no submit button");
  return /\sdisabled(=|\s|>)/.test(tag);
};
/** The text of a page, tags removed. */
const words = (el: ReactElement) => draw(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const PC: Computer = { id: "r1", name: "Sam's PC", platform: "windows", online: true, version: "1.0.0", last_seen_at: null, created_at: null };
const LAPTOP: Computer = { ...PC, id: "r2", name: "Laptop", online: false };
const SHOP: Project = {
  id: "p1",
  name: "Shop site",
  folder: { id: "f_abcdefgh", name: "shop-site" },
  computer: PC,
  budget_micros: 5_000_000,
  spent_micros: 1_500_000,
  network_mode: "open",
  created_at: null,
  updated_at: null,
};

describe("who sees the Projects app", () => {
  it("is in the list of apps, pointing at /projects", () => {
    expect(BUILT_IN_APPS.find((a) => a.id === "projects")).toMatchObject({ name: "Projects", to: "/projects" });
  });

  it("is hidden unless the server said yes", () => {
    const ids = (gates: Parameters<typeof visibleBuiltInApps>[0]) => visibleBuiltInApps(gates).map((a) => a.id);
    // Not answered yet, and "no" (not an admin, or the switch is off): hidden.
    expect(ids({})).not.toContain("projects");
    expect(ids({ projects: undefined })).not.toContain("projects");
    expect(ids({ projects: false, porch: true, home: true })).not.toContain("projects");
    expect(ids({ projects: true })).toContain("projects");
    // The other apps are as they were.
    expect(ids({})).toEqual(expect.arrayContaining(["rooms", "calendar", "study", "notes"]));
    expect(ids({})).not.toContain("home");
    expect(ids({ home: true, porch: true })).toEqual(expect.arrayContaining(["home", "porch"]));
  });

  it("says so plainly when the page is opened anyway", () => {
    const text = words(<NotAvailable />);
    expect(text).toContain("Projects isn't available");
    expect(text).toContain("admin accounts only");
  });
});

describe("money", () => {
  it("reads a typed dollar amount", () => {
    expect(dollarsToMicros("5")).toBe(5_000_000);
    expect(dollarsToMicros("5.5")).toBe(5_500_000);
    expect(dollarsToMicros(" $1,250.00 ")).toBe(1_250_000_000);
    expect(dollarsToMicros("0.01")).toBe(10_000);
    // Floating point never gets a look in.
    expect(dollarsToMicros("0.07")).toBe(70_000);
    expect(dollarsToMicros("19.99")).toBe(19_990_000);
    expect(dollarsToMicros("100000")).toBe(100_000_000_000);
  });

  it("refuses what isn't a budget", () => {
    for (const bad of ["", " ", "0", "0.00", "-5", "five", "5.555", "1e3", "5 dollars", "100000.01", "999999999", "5.", ".5"]) {
      expect(dollarsToMicros(bad), bad).toBeNull();
    }
  });

  it("shows amounts the way a receipt does", () => {
    expect(money(5_000_000)).toBe("$5.00");
    expect(money(1_250_000_000)).toBe("$1,250.00");
    expect(money(4_000)).toBe("under $0.01");
    expect(spendLine(SHOP)).toBe("$1.50 of $5.00 used");
    expect(spendLine({ spent_micros: 0, budget_micros: 5_000_000 })).toBe("$0.00 of $5.00 used");
    expect(spendPercent(SHOP)).toBe(30);
    expect(spendPercent({ spent_micros: 9_000_000, budget_micros: 5_000_000 })).toBe(100);
  });
});

describe("the code from the computer", () => {
  it("is tidied however it is typed", () => {
    expect(tidyCode("abcd efgh")).toBe("ABCD-EFGH");
    expect(tidyCode("abcd-efgh-extra")).toBe("ABCD-EFGH");
    expect(tidyCode("ab")).toBe("AB");
    expect(codeIsWhole("ABCD-EFGH")).toBe(true);
    expect(codeIsWhole("ABCD-EFG")).toBe(false);
  });

  it("names things plainly", () => {
    expect(platformName("windows")).toBe("Windows");
    expect(platformName("amiga")).toBe("Computer");
    expect(computerLine(PC)).toBe("Sam's PC · connected");
    expect(computerLine(LAPTOP)).toBe("Laptop · not connected");
    expect(computerLine(null)).toBe("Its computer was removed");
    expect(nameFromFolder("shop-site")).toBe("Shop site");
    expect(nameFromFolder("my_app.v2")).toBe("My app v2");
  });
});

describe("the project list", () => {
  it("with no computer, says what a project is and offers to connect one", () => {
    const text = words(<ProjectList projects={[]} computers={[]} onNew={noop} onConnect={noop} onRemove={noop} />);
    expect(text).toContain("No projects yet");
    expect(text).toContain("one folder on one of your own computers");
    expect(text).toContain("Connect this computer");
    expect(text).not.toContain("New project");
  });

  it("with a computer but no projects, offers a new project", () => {
    const text = words(<ProjectList projects={[]} computers={[PC]} onNew={noop} onConnect={noop} onRemove={noop} />);
    expect(text).toContain("No projects yet");
    expect(text).toContain("New project");
    expect(text).not.toContain("Connect this computer");
  });

  it("shows each project's folder, computer and budget, and opens each one", () => {
    const gone: Project = { ...SHOP, id: "p2", name: "Blog", computer: null, spent_micros: 0 };
    const html = draw(<ProjectList projects={[SHOP, gone]} computers={[PC]} onNew={noop} onConnect={noop} onRemove={noop} />);
    const text = words(<ProjectList projects={[SHOP, gone]} computers={[PC]} onNew={noop} onConnect={noop} onRemove={noop} />);
    expect(text).toContain("Shop site");
    expect(text).toContain("shop-site");
    expect(text).toContain("Sam's PC · connected");
    expect(text).toContain("$1.50 of $5.00 used");
    expect(text).toContain("Its computer was removed");
    expect(html).toContain('aria-valuenow="30"');
    expect(html).toContain('aria-label="Delete Shop site"');
    expect(html).toContain('href="/projects/p/p1"');
    expect(html).toContain('href="/projects/p/p2"');
  });

  it("the main buttons are the brand colour", () => {
    // --accent-strong is the brand terracotta, #D97757 (src/index.css).
    for (const el of [
      <ProjectList key="a" projects={[]} computers={[]} onNew={noop} onConnect={noop} onRemove={noop} />,
      <ProjectList key="b" projects={[]} computers={[PC]} onNew={noop} onConnect={noop} onRemove={noop} />,
      <ConnectForm key="c" code="" onCode={noop} found={null} busy={false} error={null} onLookUp={noop} onAllow={noop} onRefuse={noop} />,
      <NewProjectForm key="d" computers={[PC]} draft={{ computerId: "r1", folder: null, name: "", budget: "" }} onChange={noop} picking={false} saving={false} error={null} onPick={noop} onCreate={noop} onConnect={noop} />,
    ]) {
      expect(draw(el)).toMatch(/<button[^>]*bg-\[var\(--accent-strong\)\][^>]*>/);
    }
  });
});

describe("connecting a computer", () => {
  const form = (over: Partial<Parameters<typeof ConnectForm>[0]> = {}) => (
    <ConnectForm code="" onCode={noop} found={null} busy={false} error={null} onLookUp={noop} onAllow={noop} onRefuse={noop} {...over} />
  );

  it("asks for the code, and won't go on without all of it", () => {
    expect(words(form())).toContain("Code from the computer");
    expect(submitOff(draw(form()))).toBe(true);
    expect(submitOff(draw(form({ code: "ABCD-EFGH" })))).toBe(false);
  });

  it("shows what is asking before anything is allowed", () => {
    const text = words(form({ code: "ABCD-EFGH", found: { name: "Sam's PC", platform: "windows", status: "pending" } }));
    expect(text).toContain("Sam's PC (Windows) is asking to be connected to your account");
    expect(text).toContain("Allow it only if that computer is yours and is showing this code right now");
    expect(text).toContain("Allow this computer");
    expect(text).toContain("Don't allow");
    expect(text).not.toContain("Code from the computer");
  });

  it("says what went wrong", () => {
    expect(words(form({ error: "That code isn't valid any more. Ask the computer for a new one." }))).toContain("isn't valid any more");
  });

  it("lists the computers, each with a way to remove it", () => {
    const text = words(<ComputerList computers={[PC, LAPTOP]} onRemove={noop} />);
    expect(text).toContain("Sam's PC");
    expect(text).toContain("Windows · connected");
    expect(text).toContain("Windows · not connected");
    expect(text.match(/Remove/g)).toHaveLength(2);
    expect(words(<ComputerList computers={[]} onRemove={noop} />)).toBe("No computers are connected.");
  });
});

describe("a new project", () => {
  const whole: NewProjectDraft = { computerId: "r1", folder: { id: "f_abcdefgh", name: "shop-site" }, name: "Shop site", budget: "5" };
  const form = (draft: NewProjectDraft, over: Partial<Parameters<typeof NewProjectForm>[0]> = {}) => (
    <NewProjectForm computers={[PC, LAPTOP]} draft={draft} onChange={noop} picking={false} saving={false} error={null} onPick={noop} onCreate={noop} onConnect={noop} {...over} />
  );

  it("can't be made without a budget", () => {
    expect(whatIsMissing(whole, [PC])).toBeNull();
    expect(whatIsMissing({ ...whole, budget: "" }, [PC])).toBe("Set a budget.");
    expect(whatIsMissing({ ...whole, budget: "0" }, [PC])).toContain("amount in dollars");
    expect(whatIsMissing({ ...whole, budget: "lots" }, [PC])).toContain("amount in dollars");
    const html = draw(form({ ...whole, budget: "" }));
    expect(submitOff(html)).toBe(true);
    expect(html).toMatch(/<input[^>]*id="proj-budget"[^>]*required/);
    expect(words(form({ ...whole, budget: "" }))).toContain("Set a budget.");
  });

  it("needs a connected computer, a folder chosen on it, and a name", () => {
    expect(whatIsMissing({ ...whole, computerId: "" }, [PC])).toBe("Choose a computer.");
    expect(whatIsMissing({ ...whole, computerId: "r2" }, [PC, LAPTOP])).toBe("That computer isn't connected right now.");
    expect(whatIsMissing({ ...whole, folder: null }, [PC])).toBe("Choose the folder on that computer.");
    expect(whatIsMissing({ ...whole, name: "  " }, [PC])).toBe("Give the project a name.");
  });

  it("can be made once it has everything", () => {
    const html = draw(form(whole));
    expect(submitOff(html)).toBe(false);
    const text = words(form(whole));
    expect(text).toContain("shop-site");
    expect(text).toContain("Choose a different folder");
    expect(text).toContain("The AI can work in that folder and nowhere else on the computer");
    expect(text).toContain("Needed.");
  });

  it("has nowhere to type a path: the folder is chosen on the computer", () => {
    const html = draw(form({ ...whole, folder: null }));
    expect(html.match(/<input/g)).toHaveLength(3); // name and budget, and the Docker switch (a tick box)
    expect(html.match(/<input[^>]*type="checkbox"/g)).toHaveLength(1);
    expect(words(form({ ...whole, folder: null }, { picking: true }))).toContain("A window has opened on Sam's PC. Choose the folder there.");
  });

  it("can't choose a folder on a computer that isn't connected", () => {
    const text = words(form({ ...whole, computerId: "r2", folder: null }));
    expect(text).toContain("Open Promptly Desktop on Laptop, then come back.");
  });

  it("with no computer at all, sends you to connect one", () => {
    const text = words(form(whole, { computers: [] }));
    expect(text).toContain("Connect a computer first");
    expect(text).toContain("Connect this computer");
  });
});

describe("the smallest budget, and which models", () => {
  const pc = { id: "c1", name: "Desk PC", platform: "windows", online: true, version: null, last_seen_at: null, created_at: null };
  const draft = { computerId: "c1", folder: { id: "f_12345678", name: "shop" }, name: "Shop", budget: "0.10", model: "p|m" };
  const floor = { min_micros: 230_000, why: "The smallest budget with this model is $0.23: about 10 steps of work at its price. With less, the work would stop to ask for more almost as soon as it began." };

  it("refuses a budget under the minimum and says the reason the server gave", () => {
    expect(whatIsMissing(draft, [pc], floor)).toBe("The budget needs to be at least $0.23.");
    expect(whatIsMissing({ ...draft, budget: "0.23" }, [pc], floor)).toBeNull();
    expect(whatIsMissing(draft, [pc])).toBeNull();
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <NewProjectForm computers={[pc]} draft={draft} onChange={() => undefined} picking={false} saving={false} error={null} onPick={() => undefined} onCreate={() => undefined} onConnect={() => undefined} models={[{ key: "p|m", label: "Fast (Acme)" }]} hasCustomModels floor={floor} />
      </MemoryRouter>
    );
    expect(html).toContain("about 10 steps of work at its price");
    expect(html).toContain("Fast (Acme)");
    expect(html).toContain("Choose later");
    // Custom models stay out of projects, and the list says so in one line.
    expect(html).toContain("Custom models aren&#x27;t listed: they can&#x27;t work in a project.");
  });
});

describe("choosing a folder that takes a while", () => {
  const chooser = (over: Partial<Parameters<typeof FolderChooser>[0]> = {}) => (
    <FolderChooser computerName="Sam's PC" online folder={null} waiting={false} onPick={noop} onCancel={noop} onUse={noop} {...over} />
  );

  it("says the window is open on the computer, keeps saying so, and can be stopped", () => {
    const first = words(chooser({ waiting: true }));
    expect(first).toContain("A window has opened on Sam's PC. Choose the folder there.");
    expect(first).toContain("This page picks it up by itself, however long it takes (up to 15 minutes).");
    expect(first).toContain("Stop waiting");
    const later = words(chooser({ waiting: true, minutes: 4 }));
    expect(later).toContain("Still waiting (4 minutes). The window is open on Sam's PC.");
    expect(words(chooser({ waiting: true, minutes: 1 }))).toContain("Still waiting (1 minute).");
    // While it is open, a second window can't be asked for.
    const open = (draw(chooser({ waiting: true })).match(/<button[^>]*>/g) ?? [])[0];
    expect(open).toMatch(/\sdisabled(=|\s|>)/);
    expect(draw(chooser({ waiting: true }))).toContain('data-testid="pick-waiting"');
    expect(words(chooser())).not.toContain("Still waiting");
  });

  it("offers the folders already chosen on that computer, and not one that already has a project", () => {
    const known = [
      { id: "f_aaaaaaaa", name: "shop-site", git: true, project: null },
      { id: "f_bbbbbbbb", name: "blog", git: false, project: { id: "p9", name: "Blog" } },
    ];
    const text = words(chooser({ known }));
    expect(text).toContain("Or use a folder already chosen on Sam's PC:");
    expect(text).toContain("shop-site");
    expect(text).toContain("already the project Blog");
    const tags = draw(chooser({ known })).split("<button").slice(1);
    expect(tags.find((b) => b.includes("shop-site"))?.split(">")[0]).not.toMatch(/\sdisabled(=|\s|$)/);
    expect(tags.find((b) => b.includes(">blog<"))?.split(">")[0]).toMatch(/\sdisabled(=|\s|$)/);
    // The one already chosen isn't offered again, and nothing is offered from a computer that is away.
    expect(words(chooser({ known: [known[0]], folder: { id: "f_aaaaaaaa", name: "shop-site" } }))).not.toContain("Or use a folder");
    expect(words(chooser({ known, online: false }))).not.toContain("Or use a folder");
    // Never a place to type a path.
    expect(draw(chooser({ known }))).not.toContain("<input");
  });

  it("the new-project page shows both", () => {
    const text = words(
      <NewProjectForm
        computers={[PC]}
        draft={{ computerId: "r1", folder: null, name: "", budget: "" }}
        onChange={noop}
        picking
        pickMinutes={2}
        knownFolders={[{ id: "f_aaaaaaaa", name: "shop-site" }]}
        onCancelPick={noop}
        onUseFolder={noop}
        saving={false}
        error={null}
        onPick={noop}
        onCreate={noop}
        onConnect={noop}
      />
    );
    expect(text).toContain("Still waiting (2 minutes). The window is open on Sam's PC.");
    expect(text).toContain("Or use a folder already chosen on Sam's PC:");
  });
});

describe("a computer connected again", () => {
  const found = (again: { name: string; removed: boolean }) => (
    <ConnectForm code="ABCD-EFGH" onCode={noop} found={{ name: "Sam's PC", platform: "windows", status: "pending", again }} busy={false} error={null} onLookUp={noop} onAllow={noop} onRefuse={noop} />
  );

  it("says it is the same computer, so nobody expects a second one", () => {
    expect(words(found({ name: "Desk PC", removed: false }))).toContain("This is Desk PC, which is already one of your computers. Allowing it connects it again as the same computer, and its projects carry on.");
    expect(words(found({ name: "Desk PC", removed: true }))).toContain("You connected this computer before, as Desk PC, and removed it.");
  });
});

describe("moving a project to another computer", () => {
  const form = (over: Partial<Parameters<typeof MoveForm>[0]> = {}) => (
    <MoveForm
      project={{ ...SHOP, computer: null }}
      computers={[PC, LAPTOP]}
      computerId="r1"
      onComputer={noop}
      folder={null}
      busy={false}
      saving={false}
      error={null}
      waiting={false}
      starting={false}
      minutes={0}
      known={[]}
      onPick={noop}
      onCancelPick={noop}
      onUse={noop}
      onMove={noop}
      onClose={noop}
      {...over}
    />
  );

  it("needs a connected computer and the folder chosen again there, and nothing going on", () => {
    const folder = { id: "f_newfolder", name: "shop-site" };
    expect(whyNotMove(SHOP, PC, folder, true)).toBe("Stop the work that is going on (or waiting) first.");
    expect(whyNotMove(SHOP, null, folder, false)).toBe("Choose a computer.");
    expect(whyNotMove(SHOP, LAPTOP, folder, false)).toBe("That computer isn't connected right now.");
    expect(whyNotMove(SHOP, PC, null, false)).toBe("Choose the folder on that computer.");
    expect(whyNotMove(SHOP, PC, SHOP.folder, false)).toBe("The project is already on that folder.");
    expect(whyNotMove(SHOP, PC, folder, false)).toBeNull();
    expect(submitOff(draw(form()))).toBe(true);
    expect(submitOff(draw(form({ folder })))).toBe(false);
    expect(submitOff(draw(form({ folder, busy: true })))).toBe(true);
  });

  it("says what stays, what doesn't, and uses plain words", () => {
    const text = words(form());
    expect(text).toContain("This project's computer was removed. Its folder was shop-site.");
    expect(text).toContain("The conversations, the budget and what was spent stay as they are.");
    expect(text).toContain("One thing does not come along: rewinding prompts from before the move.");
    expect(text).toContain("Move the project here");
    expect(words(form({ project: SHOP }))).toContain("This project is on Sam's PC, in the folder shop-site.");
    expect(words(form({ computers: [] }))).toContain("None of your computers is connected to Promptly.");
    expect(text).not.toMatch(/\brunner\b|\bworkroom\b|\broom\b/i);
  });
});
