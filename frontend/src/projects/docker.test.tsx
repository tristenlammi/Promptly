// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Attachment, Computer, Project, Step, Turn, TurnSummary } from "@/api/projects";

import { AttachmentTray, PUT_NEEDS_UPDATE, SentAttachments, toWire, type Pending } from "./attach";
import { DOCKER_TRADEOFF, dockerChangeWords, dockerHint, DockerOfferCard, DockerSetting, NewProjectDocker, offerWords, TurnOffDocker } from "./docker";
import { cantPreview, emptyWords, ServicesList, type Services } from "./services";
import { ProjectSettings } from "./settings";
import { EMPTY, putKey, reduce, type StreamEvent, type Work } from "./stream";
import { draftUsesDocker, NewProjectForm, type NewProjectDraft } from "./views";
import { SummaryCard, TurnView } from "./work";
import { activity, openPuts, puttingWords } from "./workWords";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(el);
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const words = (el: ReactElement) => text(draw(el));

const mounted: [Root, HTMLDivElement][] = [];
function mount(el: ReactElement): HTMLDivElement {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  act(() => root.render(el));
  mounted.push([root, box]);
  return box;
}
afterEach(() => {
  for (const [root, box] of mounted.splice(0)) {
    act(() => root.unmount());
    box.remove();
  }
});
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to click");
  act(() => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
};
const one = (within: Element, testid: string) => within.querySelector(`[data-testid="${testid}"]`);
const all = (within: Element, testid: string) => Array.from(within.querySelectorAll(`[data-testid="${testid}"]`));
const said = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
/** Let promises that are already settled run their ``then``s, inside React's act. */
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const pc = (docker?: Computer["docker"]): Computer => ({ id: "r1", name: "Sam's PC", platform: "windows", online: true, version: "1", last_seen_at: null, created_at: null, ...(docker === undefined ? {} : { docker }) });
const project = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  name: "Shop",
  folder: { id: "f1", name: "shop-site" },
  computer: pc({ available: true, reason: "" }),
  budget_micros: 5_000_000,
  spent_micros: 0,
  network_mode: "open",
  model: { provider_id: "pr", model_id: "m" },
  check_commands: ["npm test"],
  uses_docker: false,
  docker_offer: false,
  binary_puts: null,
  created_at: null,
  updated_at: null,
  ...over,
});
const TURN: Turn = { id: "t1", thread_id: "th1", seq: 1, prompt: "Build it", status: "running", pause_reason: null, model: { provider_id: "pr", model_id: "m" }, check_command: null, has_checkpoint: true, rewound: false, summary: null, created_at: null, finished_at: null };
const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });

// ------------------------------------------------------------------ the switch in Project settings

describe("the Docker switch in a project's settings", () => {
  it("asks before anything changes, says the trade-off where it is turned on, and changes only on yes", () => {
    const onChange = vi.fn();
    const box = mount(<DockerSetting project={project()} busy={false} onChange={onChange} />);
    const sw = one(box, "docker-switch") as HTMLInputElement;
    expect(said(box)).toContain("This project uses Docker");
    expect(sw.checked).toBe(false);
    expect(sw.disabled).toBe(false);
    expect(one(box, "docker-confirm")).toBeNull();
    click(sw);
    // Nothing was switched: a question first, in plain words, with the honest trade-off.
    expect(onChange).not.toHaveBeenCalled();
    const ask = one(box, "docker-confirm");
    expect(ask?.getAttribute("data-to")).toBe("on");
    expect(said(ask)).toContain("Turn on Docker for this project?");
    expect(said(ask)).toContain("The sandbox is made again. Your folder is not touched. Anything running in the sandbox stops.");
    expect(said(ask)).not.toContain("thrown away. ");
    for (const line of DOCKER_TRADEOFF) expect(said(one(ask as Element, "docker-tradeoff"))).toContain(line);
    expect(said(ask)).toContain("can no longer guarantee that agents' commands can't change this folder's git history (.git)");
    expect(said(ask)).toContain("Promptly's own saved points are kept outside the folder, so you can still rewind");
    expect(said(ask)).toContain("\"Stop everything\" on the computer throws away the images that were built");
    // Cancel: still nothing.
    click(one(box, "docker-confirm-no"));
    expect(one(box, "docker-confirm")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    click(one(box, "docker-switch"));
    click(one(box, "docker-confirm-yes"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("going back to an ordinary project says the images and volumes are thrown away", () => {
    const onChange = vi.fn();
    const box = mount(<DockerSetting project={project({ uses_docker: true })} busy={false} onChange={onChange} />);
    expect((one(box, "docker-switch") as HTMLInputElement).checked).toBe(true);
    // While it is on, what it means stays in view.
    expect(one(box, "docker-tradeoff")).not.toBeNull();
    click(one(box, "docker-switch"));
    const ask = one(box, "docker-confirm");
    expect(ask?.getAttribute("data-to")).toBe("off");
    expect(said(ask)).toContain("Turn off Docker for this project?");
    expect(said(ask)).toContain("Anything running in the sandbox stops, and the images and volumes built inside it are thrown away.");
    expect(said(ask)).toContain("Your folder is not touched.");
    click(one(box, "docker-confirm-yes"));
    expect(onChange).toHaveBeenCalledWith(false);
    expect(dockerChangeWords(false).yes).toBe("Turn off Docker");
    expect(dockerChangeWords(true).yes).toBe("Turn on Docker");
  });

  it("can't be changed while work is going, and shows the server's own sentence when it refused", () => {
    const busy = mount(<DockerSetting project={project()} busy onChange={noop} />);
    expect((one(busy, "docker-switch") as HTMLInputElement).disabled).toBe(true);
    expect(said(one(busy, "docker-busy"))).toBe("This can be changed once the work that is going has finished.");
    const refused = mount(<DockerSetting project={project()} busy={false} error="This can't be changed while the project is working. Stop it or wait for it to finish first." onChange={noop} />);
    expect(said(one(refused, "docker-error"))).toBe("This can't be changed while the project is working. Stop it or wait for it to finish first.");
    expect(one(refused, "docker-error")?.getAttribute("role")).toBe("alert");
    // In the question too, when that is where it was refused.
    click(one(refused, "docker-switch"));
    expect(said(one(one(refused, "docker-confirm") as Element, "docker-error"))).toContain("can't be changed while the project is working");
  });

  it("says whether Docker projects work on the project's computer", () => {
    expect(dockerHint(pc({ available: true, reason: "" }))).toEqual({ state: "available", text: "Docker projects: available", blocks: false });
    expect(dockerHint(pc({ available: false, reason: "Sysbox is not installed there" }))).toEqual({ state: "unavailable", text: "Docker isn't available on Sam's PC yet: Sysbox is not installed there", blocks: true });
    expect(dockerHint(pc({ available: false, reason: "" })).text).toBe("Docker isn't available on Sam's PC yet.");
    // "Not looked at yet" is only "not known yet": the switch stays.
    expect(dockerHint(pc({ available: false, reason: "it has not been looked at yet" }))).toEqual({ state: "unchecked", text: "Not checked on Sam's PC yet; it is checked when the sandbox first starts.", blocks: false });
    // An older Promptly Desktop says nothing: neither does the page.
    expect(dockerHint(pc(null))).toEqual({ state: "unknown", text: null, blocks: false });
    expect(dockerHint(pc())).toEqual({ state: "unknown", text: null, blocks: false });
    expect(dockerHint(null).blocks).toBe(false);

    const ok = mount(<DockerSetting project={project()} busy={false} onChange={noop} />);
    expect(said(one(ok, "docker-availability"))).toBe("Docker projects: available");
    const not = mount(<DockerSetting project={project({ computer: pc({ available: false, reason: "Sysbox is not installed there" }) })} busy={false} onChange={noop} />);
    expect(said(one(not, "docker-availability"))).toBe("Docker isn't available on Sam's PC yet: Sysbox is not installed there");
    expect((one(not, "docker-switch") as HTMLInputElement).disabled).toBe(true);
    // A Docker project on a computer that can't: it can still be turned off.
    const stuck = mount(<DockerSetting project={project({ uses_docker: true, computer: pc({ available: false, reason: "Sysbox is not installed there" }) })} busy={false} onChange={noop} />);
    expect((one(stuck, "docker-switch") as HTMLInputElement).disabled).toBe(false);
    const unchecked = mount(<DockerSetting project={project({ computer: pc({ available: false, reason: "it has not been looked at yet" }) })} busy={false} onChange={noop} />);
    expect(said(one(unchecked, "docker-availability"))).toBe("Not checked on Sam's PC yet; it is checked when the sandbox first starts.");
    expect((one(unchecked, "docker-switch") as HTMLInputElement).disabled).toBe(false);
    const old = mount(<DockerSetting project={project({ computer: pc(null) })} busy={false} onChange={noop} />);
    expect(one(old, "docker-availability")).toBeNull();
    expect((one(old, "docker-switch") as HTMLInputElement).disabled).toBe(false);
  });

  it("sits in Project settings, with the services of a Docker project under it", () => {
    const settings = (over: Partial<Parameters<typeof ProjectSettings>[0]> = {}) => (
      <ProjectSettings project={project()} hasCrew={false} crewWords="Test model" models={[]} anyCustom={false} busy={false} online awaySince={null} suggestions={[]} saving={false} once={null} onModel={noop} onCrew={noop} onChecks={noop} onNoSuggestions={noop} onOnce={noop} onDefaultMinutes={noop} onMove={noop} onDocker={noop} services={<p>SERVICES HERE</p>} {...over} />
    );
    const plain = draw(settings());
    expect(plain).toContain('data-testid="setup-docker"');
    expect(text(plain)).toContain("This project uses Docker");
    expect(text(plain)).not.toContain("SERVICES HERE"); // an ordinary project has none
    expect(text(draw(settings({ project: project({ uses_docker: true }) })))).toContain("SERVICES HERE");
    expect(draw(settings({ busy: true }))).toMatch(/<input[^>]*data-testid="docker-switch"[^>]*disabled/);
  });
});

// ------------------------------------------------------------------ the offer

describe("the offer for a folder that has Docker files", () => {
  it("inside a project: asks, never switches by itself, and each answer is the owner's", () => {
    const onUse = vi.fn();
    const onNotNow = vi.fn();
    const box = mount(<DockerOfferCard found={["compose.yaml", "Dockerfile"]} onUse={onUse} onNotNow={onNotNow} />);
    expect(said(one(box, "docker-offer"))).toContain("This folder has Docker files (compose.yaml, Dockerfile). Let this project use Docker?");
    expect(offerWords(["compose.yaml"])).toBe("This folder has Docker files (compose.yaml). Let this project use Docker?");
    expect(onUse).not.toHaveBeenCalled();
    // "Use Docker" asks first: the sandbox is made again, and the trade-off is said.
    click(one(box, "docker-offer-use"));
    expect(onUse).not.toHaveBeenCalled();
    expect(said(one(box, "docker-confirm"))).toContain("The sandbox is made again.");
    expect(one(box, "docker-tradeoff")).not.toBeNull();
    click(one(box, "docker-confirm-yes"));
    expect(onUse).toHaveBeenCalledTimes(1);
    expect(onNotNow).not.toHaveBeenCalled();

    const other = mount(<DockerOfferCard found={["compose.yaml"]} onUse={onUse} onNotNow={onNotNow} />);
    click(one(other, "docker-offer-no"));
    expect(onNotNow).toHaveBeenCalledTimes(1);
    expect(onUse).toHaveBeenCalledTimes(1);
    // Nothing found: nothing shown.
    expect(draw(<DockerOfferCard found={[]} onUse={noop} onNotNow={noop} />)).toBe("");
  });

  it("on the new-project page: Use Docker only sets the switch, Not now hides the offer, and neither happens by itself", () => {
    const onChange = vi.fn();
    const box = mount(<NewProjectDocker computer={pc({ available: true, reason: "" })} folderId="f1" found={["compose.yaml"]} uses={false} onChange={onChange} />);
    expect((one(box, "docker-switch") as HTMLInputElement).checked).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(one(box, "docker-tradeoff")).toBeNull();
    expect(said(one(box, "docker-offer"))).toContain("This folder has Docker files (compose.yaml). Let this project use Docker?");
    click(one(box, "docker-offer-use"));
    expect(onChange).toHaveBeenCalledWith(true);
    // Not now: gone for this folder, and nothing was switched.
    const other = mount(<NewProjectDocker computer={pc(null)} folderId="f1" found={["compose.yaml"]} uses={false} onChange={onChange} />);
    click(one(other, "docker-offer-no"));
    expect(one(other, "docker-offer")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
    // Once it is on: the offer is over and the trade-off is in view.
    const on = mount(<NewProjectDocker computer={pc(null)} folderId="f1" found={["compose.yaml"]} uses onChange={onChange} />);
    expect(one(on, "docker-offer")).toBeNull();
    expect((one(on, "docker-switch") as HTMLInputElement).checked).toBe(true);
    for (const line of DOCKER_TRADEOFF) expect(said(one(on, "docker-tradeoff"))).toContain(line);
    // No Docker files, or no folder yet: no offer, only the switch.
    expect(one(mount(<NewProjectDocker computer={pc(null)} folderId="f1" found={[]} uses={false} onChange={noop} />), "docker-offer")).toBeNull();
    expect(one(mount(<NewProjectDocker computer={pc(null)} folderId={null} found={["compose.yaml"]} uses={false} onChange={noop} />), "docker-offer")).toBeNull();
  });

  it("on the new-project page: says when the chosen computer can't, and only then takes the switch away", () => {
    const not = mount(<NewProjectDocker computer={pc({ available: false, reason: "Sysbox is not installed there" })} folderId="f1" found={["compose.yaml"]} uses onChange={noop} />);
    expect(said(one(not, "docker-availability"))).toBe("Docker isn't available on Sam's PC yet: Sysbox is not installed there");
    const sw = one(not, "docker-switch") as HTMLInputElement;
    expect(sw.disabled).toBe(true);
    expect(sw.checked).toBe(false); // even if it was on for another computer
    expect(one(not, "docker-offer")).toBeNull();
    const unchecked = mount(<NewProjectDocker computer={pc({ available: false, reason: "it has not been looked at yet" })} folderId="f1" found={[]} uses={false} onChange={noop} />);
    expect(said(one(unchecked, "docker-availability"))).toBe("Not checked on Sam's PC yet; it is checked when the sandbox first starts.");
    expect((one(unchecked, "docker-switch") as HTMLInputElement).disabled).toBe(false);
    // Available, or an older Promptly Desktop that doesn't say: nothing is said, and the switch is there.
    for (const docker of [{ available: true, reason: "" }, null]) {
      const box = mount(<NewProjectDocker computer={pc(docker)} folderId="f1" found={[]} uses={false} onChange={noop} />);
      expect(one(box, "docker-availability")).toBeNull();
      expect((one(box, "docker-switch") as HTMLInputElement).disabled).toBe(false);
    }
    // What is sent when the project is made follows the same rule.
    const draft: NewProjectDraft = { computerId: "r1", folder: { id: "f1", name: "shop-site" }, name: "Shop", budget: "5", usesDocker: true };
    expect(draftUsesDocker(draft, [pc({ available: true, reason: "" })])).toBe(true);
    expect(draftUsesDocker(draft, [pc(null)])).toBe(true);
    expect(draftUsesDocker(draft, [pc({ available: false, reason: "Sysbox is not installed there" })])).toBe(false);
    expect(draftUsesDocker({ ...draft, usesDocker: false }, [pc(null)])).toBe(false);
  });

  it("is part of the new-project form, under the folder", () => {
    const draft: NewProjectDraft = { computerId: "r1", folder: { id: "f1", name: "shop-site" }, name: "Shop", budget: "5" };
    const form = (over: Partial<Parameters<typeof NewProjectForm>[0]> = {}) => (
      <NewProjectForm computers={[pc({ available: true, reason: "" })]} draft={draft} onChange={noop} picking={false} saving={false} error={null} onPick={noop} onCreate={noop} onConnect={noop} {...over} />
    );
    expect(words(form())).toContain("This project uses Docker");
    expect(draw(form())).not.toContain('data-testid="docker-offer"');
    expect(words(form({ dockerFiles: ["docker-compose.yml"] }))).toContain("This folder has Docker files (docker-compose.yml). Let this project use Docker?");
    expect(draw(form({ dockerFiles: ["docker-compose.yml"] }))).not.toMatch(/<input[^>]*data-testid="docker-switch"[^>]*checked/);
    expect(draw(form({ draft: { ...draft, usesDocker: true } }))).toMatch(/<input[^>]*data-testid="docker-switch"[^>]*checked/);
  });
});

// ------------------------------------------------------------------ services

describe("a Docker project's services", () => {
  const SERVICES: Services = {
    docker: true,
    compose: true,
    note: null,
    services: [
      { service: "db", name: "shop-db-1", state: "running", health: "healthy", ports: [{ published: 5432, target: 5432, protocol: "tcp" }] },
      { service: "dns", name: "shop-dns-1", state: "exited", health: "", ports: [{ published: 5353, target: 53, protocol: "udp" }, { published: 80, target: 80, protocol: "tcp" }] },
      { service: "web", name: "shop-web-1", state: "running", health: "", ports: [{ published: 8080, target: 80, protocol: "tcp" }] },
      { service: "worker", name: "shop-worker-1", state: "running", health: "", ports: [] },
    ],
  };

  it("asks once when opened and again only on Refresh, and lists each service with its state, health and ports", async () => {
    const load = vi.fn(() => Promise.resolve(SERVICES));
    const box = mount(<ServicesList projectId="p1" load={load} onPreview={noop} />);
    expect(one(box, "services")?.getAttribute("data-state")).toBe("loading");
    expect(said(box)).toContain("Asking your computer");
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("p1", undefined);
    const rows = all(box, "service");
    expect(rows.map((r) => said(one(r, "service-name")))).toEqual(["db", "dns", "web", "worker"]);
    expect(said(one(rows[0], "service-state"))).toBe("running · healthy");
    expect(said(one(rows[1], "service-state"))).toBe("exited");
    expect(said(rows[2])).toContain("port 8080 (80 inside)");
    expect(said(rows[3])).toContain("Publishes no port, so there is nothing to preview.");
    // A TCP port from 1024 up can be previewed; the others say why not.
    expect(all(rows[0], "service-preview")).toHaveLength(1);
    expect(all(rows[1], "service-preview")).toHaveLength(0);
    expect(said(rows[1])).toContain("can't be previewed: it isn't a TCP port");
    expect(said(rows[1])).toContain("can't be previewed: only ports from 1024 up can be");
    expect(one(rows[2], "service-preview")?.getAttribute("aria-label")).toBe("Preview web on port 8080");
    click(one(box, "services-refresh"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("Preview hands the published port to whoever draws the list, which opens the live preview on it", async () => {
    const onPreview = vi.fn();
    const box = mount(<ServicesList projectId="p1" load={() => Promise.resolve(SERVICES)} onPreview={onPreview} />);
    await settle();
    expect(all(box, "service-preview").map((b) => said(b))).toEqual(["Preview", "Preview"]);
    click(all(box, "service-preview")[1]);
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenCalledWith(8080);
    // No stand-in any more: nothing is announced on the window, and nothing says the preview is missing.
    expect(one(box, "preview-untaken")).toBeNull();
    // With nobody to open it (a place that only lists), no button is drawn: never one that does nothing.
    const alone = mount(<ServicesList projectId="p1" load={() => Promise.resolve(SERVICES)} />);
    await settle();
    expect(all(alone, "service-preview")).toHaveLength(0);
    expect(all(alone, "service-port").length).toBeGreaterThan(0);
  });

  it("says which service the preview is showing, and offers the others as a switch", async () => {
    const onPreview = vi.fn();
    const box = mount(<ServicesList projectId="p1" load={() => Promise.resolve(SERVICES)} onPreview={onPreview} current={8080} />);
    await settle();
    expect(said(one(box, "service-showing"))).toBe("Showing in the preview");
    // One preview at a time: the other published port is a switch, not a second preview.
    expect(all(box, "service-preview").map((b) => said(b))).toEqual(["Show this instead"]);
    click(all(box, "service-preview")[0]);
    expect(onPreview).toHaveBeenCalledWith(5432);
    // While one is being started the buttons wait.
    const waiting = mount(<ServicesList projectId="p1" load={() => Promise.resolve(SERVICES)} onPreview={onPreview} busy />);
    await settle();
    expect(all(waiting, "service-preview").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("knows which published ports can be shown", () => {
    expect(cantPreview({ published: 1024, protocol: "tcp" })).toBeNull();
    expect(cantPreview({ published: 1023, protocol: "tcp" })).toContain("1024");
    expect(cantPreview({ published: 5000, protocol: "udp" })).toContain("TCP");
  });

  it("says in plain words when there is nothing to list, what the Docker inside said, and when the computer couldn't be asked", async () => {
    expect(emptyWords({ docker: false, compose: false, services: [] })).toContain("Nothing is running in the sandbox yet.");
    expect(emptyWords({ docker: true, compose: false, services: [] })).toBe("No compose file was found in this folder, so there are no services to list.");
    expect(emptyWords({ docker: true, compose: true, services: [] })).toContain("haven't been started yet");
    expect(emptyWords(SERVICES)).toBeNull();

    const none = mount(<ServicesList projectId="p1" load={() => Promise.resolve({ docker: true, compose: false, services: [], note: "no configuration file provided: not found" })} />);
    await settle();
    expect(one(none, "services")?.getAttribute("data-state")).toBe("empty");
    expect(said(one(none, "services-empty"))).toBe("No compose file was found in this folder, so there are no services to list.");
    expect(said(one(none, "services-note"))).toBe("What the Docker in the sandbox said: no configuration file provided: not found");

    // The server's own sentence (409): the computer is away, or its Promptly Desktop is too old.
    const refuse = () => Promise.reject({ isAxiosError: true, response: { status: 409, data: { detail: "Update Promptly Desktop on Sam's PC to see this project's services." } } });
    const old = mount(<ServicesList projectId="p1" load={refuse} />);
    await settle();
    expect(one(old, "services")?.getAttribute("data-state")).toBe("error");
    expect(said(one(old, "services-error"))).not.toBe("");
    expect(all(old, "service")).toHaveLength(0);
    expect((one(old, "services-refresh") as HTMLButtonElement).disabled).toBe(false);

    // Not a Docker project: nothing is asked at all.
    const load = vi.fn(() => Promise.resolve(SERVICES));
    const plain = mount(<ServicesList projectId="p1" usesDocker={false} load={load} />);
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(said(plain)).toBe("This isn't a Docker project, so it has no services to list.");
  });
});

// ------------------------------------------------------------------ a failure that says Docker can't be used here

describe("a Docker project whose sandbox couldn't be used", () => {
  const summary = (error_code: string | undefined): TurnSummary => ({
    state: "failed",
    error: "This computer isn't set up for Docker projects yet, so nothing was run.",
    error_detail: "Docker isn't available on this computer's sandbox engine: Sysbox is not installed. Projects that don't use Docker still work.",
    ...(error_code ? { error_code } : {}),
    not_started: "sandbox",
  });
  const failed: Turn = { ...TURN, status: "failed" };
  const card = (code: string | undefined, off: ReactElement | undefined = <TurnOffDocker onConfirm={noop} />) => <SummaryCard turn={failed} summary={summary(code)} dockerOff={off} />;

  it("reads like any sandbox that couldn't start: one plain sentence, the computer's words under Details, nothing changed", () => {
    for (const code of ["docker_unavailable", "docker_not_ready", "docker_wall", "docker_old"]) {
      const html = draw(card(code));
      expect(text(html)).toContain("This computer isn't set up for Docker projects yet, so nothing was run.");
      expect(html).toContain('data-testid="error-detail"');
      expect(text(html)).toContain("Details");
      expect(text(html)).toContain("Sysbox is not installed.");
      expect(text(html)).toContain("The sandbox never started, so nothing was run and nothing in the folder was touched.");
    }
  });

  it("offers to turn Docker off for the two codes that say this computer can't, and asks first", () => {
    for (const code of ["docker_unavailable", "docker_old"]) expect(text(draw(card(code)))).toContain("Turn off Docker for this project");
    for (const code of ["docker_not_ready", "docker_wall", "engine", undefined]) expect(text(draw(card(code)))).not.toContain("Turn off Docker for this project");
    // Nothing to offer (not a Docker project any more): no button.
    expect(draw(<SummaryCard turn={failed} summary={summary("docker_unavailable")} />)).not.toContain("docker-off");
    // Through the prompt's own view too.
    expect(text(draw(<TurnView turn={{ ...failed, summary: summary("docker_old") }} steps={[]} output={{}} writing={undefined} gate={null} online computerName="Sam's PC" budgetMicros={5_000_000} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} dockerOff={<TurnOffDocker onConfirm={noop} />} />))).toContain("Turn off Docker for this project");

    const onConfirm = vi.fn();
    const box = mount(<TurnOffDocker onConfirm={onConfirm} />);
    expect(said(box)).toContain("Projects that don't use Docker still work on this computer.");
    click(one(box, "docker-off-button"));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(said(one(box, "docker-confirm"))).toContain("Turn off Docker for this project?");
    click(one(box, "docker-confirm-yes"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------------------ putting any file in the project

describe("a file on its way into the project folder", () => {
  const feed = (events: StreamEvent[], from: Work = EMPTY) => events.reduce(reduce, from);
  const hello: StreamEvent = { ev: "hello", turns: [TURN], gates: [], online: true, spent_micros: 0, budget_micros: 5_000_000, live: [] };
  const put = step(2, "put", { att: "a2", name: "logo.png", path: "assets/logo.png", src: "prompt" }, "r1");
  const done = (ok: boolean, more: Step["payload"] = {}) => step(3, "put_done", { att: "a2", name: "logo.png", path: "assets/logo.png", src: "prompt", ok, ...more }, "r1");

  it("the stream keeps how far each put has got, between its start and its end", () => {
    let w = feed([hello, { ev: "step", turn: "t1", step: put }]);
    expect(w.puts).toEqual({});
    w = feed([{ ev: "put", turn: "t1", att: "a2", src: "prompt", sent: 262_144, size: 655_360 }], w);
    expect(w.puts.t1[putKey("prompt", "a2")]).toEqual({ sent: 262_144, size: 655_360 });
    const before = w;
    w = feed([{ ev: "put", turn: "t1", att: "a2", src: "prompt", sent: 524_288, size: 655_360 }], w);
    expect(w.puts.t1[putKey("prompt", "a2")].sent).toBe(524_288);
    expect(before.puts.t1[putKey("prompt", "a2")].sent).toBe(262_144); // a pure function: the state before is as it was
    // Another message's file is kept apart.
    w = feed([{ ev: "put", turn: "t1", att: "a2", src: "s9", sent: 1, size: 10 }], w);
    expect(Object.keys(w.puts.t1).sort()).toEqual([putKey("prompt", "a2"), putKey("s9", "a2")].sort());
    // Its end takes it away, whichever way it ended.
    w = feed([{ ev: "step", turn: "t1", step: done(true) }], w);
    expect(w.puts.t1[putKey("prompt", "a2")]).toBeUndefined();
    expect(w.puts.t1[putKey("s9", "a2")]).toEqual({ sent: 1, size: 10 });
    // Progress that arrives after the end, and events that aren't whole, change nothing.
    expect(feed([{ ev: "put", turn: "t1", att: "a2", src: "prompt", sent: 655_360, size: 655_360 }], w)).toBe(w);
    expect(feed([{ ev: "put", turn: "t1", att: "a2", src: "s9" }], w)).toBe(w);
    expect(feed([{ ev: "put", att: "a2", src: "s9", sent: 1, size: 2 }], w)).toBe(w);
  });

  it("is said while it goes, with how far it has got, on a line and on the file's chip", () => {
    expect(puttingWords("logo.png", { sent: 262_144, size: 655_360 })).toBe("Putting logo.png in the project… 40%");
    expect(puttingWords("logo.png")).toBe("Putting logo.png in the project…");
    expect(puttingWords("logo.png", { sent: 0, size: 0 })).toBe("Putting logo.png in the project…");
    expect(puttingWords("logo.png", { sent: 999, size: 10 })).toBe("Putting logo.png in the project… 100%");
    const puts = { [putKey("prompt", "a2")]: { sent: 262_144, size: 655_360 } };
    const rows = activity([put], { status: "running" }, puts);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "note", note: "putting", text: "Putting logo.png in the project… 40%" });
    expect(openPuts([put], { status: "running" }, puts)).toEqual({ a2: "Putting logo.png in the project… 40%" });
    // Over: the line is the outcome's, and nothing is "on its way".
    expect(activity([put, done(true)], { status: "running" }, puts).map((r) => r.text)).toEqual(["Put logo.png in the project at assets/logo.png."]);
    expect(openPuts([put, done(true)], { status: "running" }, puts)).toEqual({});
    expect(activity([put, done(false, { error: "Update Promptly Desktop on that computer to put this file in the project.", code: "old_runner" })], { status: "done" }).map((r) => r.text)).toEqual([
      "logo.png couldn't be put in the project at assets/logo.png: Update Promptly Desktop on that computer to put this file in the project.",
    ]);
    // Work that isn't going shows no progress line.
    expect(activity([put], { status: "stopped" }, puts)).toEqual([]);
    expect(openPuts([put], { status: "paused" }, puts)).toEqual({});

    const turn: Turn = { ...TURN, attachments: [{ id: "a2", name: "logo.png", kind: "image", put: "assets/logo.png" }] };
    const view = (steps: Step[]) => <TurnView turn={turn} steps={steps} puts={puts} output={{}} writing={undefined} gate={null} online computerName="Sam's PC" budgetMicros={5_000_000} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />;
    const going = draw(view([put]));
    expect(going).toContain('data-testid="putting"');
    expect(going).toContain('data-testid="chip-putting"');
    expect(text(going)).toContain("logo.png picture · Putting logo.png in the project… 40%");
    const over = draw(view([put, done(true)]));
    expect(over).not.toContain('data-testid="chip-putting"');
    expect(text(over)).toContain("logo.png picture · put in the project at assets/logo.png");
    expect(words(<SentAttachments items={turn.attachments} />)).toContain("put in the project at assets/logo.png");
  });

  it("any file can be put in the project; an older Promptly Desktop takes only text, and the page says so", () => {
    const file = (over: Partial<Attachment> = {}): Attachment => ({ id: "a2", name: "logo.png", mime: "image/png", size: 48_000, kind: "image", pages: null, chars: null, cut: false, read_chars: null, can_put: true, put_as: "file", default_path: "attachments/logo.png", ...over });
    const item = (over: Partial<Pending> = {}): Pending => ({ key: "k", name: "logo.png", state: "ready", file: file(), ...over });
    const tray = (items: Pending[], binaryPuts?: boolean | null) => <AttachmentTray items={items} sees binaryPuts={binaryPuts} onRemove={noop} onChange={noop} />;
    // A picture is offered like any other file, whether or not the computer's Desktop is known to be new enough.
    for (const known of [undefined, null, true]) {
      const html = draw(tray([item()], known));
      expect(html).toMatch(/<button[^>]*data-testid="put-offer"/);
      expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-testid="put-offer"/);
      expect(text(html)).not.toContain("only text files");
      expect(text(html)).not.toContain("Update Promptly Desktop");
    }
    // Known to be too old: the offer is switched off for a file that goes in pieces, with the reason. Text still goes.
    const old = draw(tray([item(), item({ key: "k2", name: "notes.md", file: file({ id: "a1", name: "notes.md", kind: "document", put_as: "text" }) })], false));
    expect(old.match(/<button[^>]*disabled[^>]*data-testid="put-offer"/g)).toHaveLength(1);
    expect(old.match(/data-testid="put-offer"/g)).toHaveLength(2);
    expect(text(old)).toContain(PUT_NEEDS_UPDATE);
    expect(PUT_NEEDS_UPDATE).toBe("Update Promptly Desktop on that computer to put pictures and other files in the project. It is still attached for the AI.");
    expect(old.match(/data-testid="put-old"/g)).toHaveLength(1);
    // A place chosen before (a message put back by a rewind) is not sent for such a file; the file still is.
    const chosen = [item({ put: "assets/logo.png" }), item({ key: "k2", file: file({ id: "a1", put_as: "text" }), put: "docs/notes.md" })];
    expect(toWire(chosen, false)).toEqual([{ id: "a2" }, { id: "a1", put_path: "docs/notes.md" }]);
    expect(toWire(chosen, null)).toEqual([{ id: "a2", put_path: "assets/logo.png" }, { id: "a1", put_path: "docs/notes.md" }]);
    expect(toWire(chosen)).toEqual([{ id: "a2", put_path: "assets/logo.png" }, { id: "a1", put_path: "docs/notes.md" }]);
    expect(text(draw(tray([chosen[0]], false)))).not.toContain("Will be put in the project");
  });
});
