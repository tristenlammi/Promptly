// Promptly Projects: a Docker project, in the real page.
//
// A folder with a compose file is chosen for a new project: the page says
// whether the chosen computer can do Docker projects, offers Docker because
// of the files it found (never switching by itself), and says the trade-off
// where it is turned on. A request then runs, and the computer was asked for
// a Docker sandbox. Project settings list the compose services with a Preview
// action. A picture is attached with "Put this in the project" and arrives in
// the folder in pieces, byte for byte. Then the computer can't make Docker
// sandboxes: the request fails with a plain sentence, the computer's own
// reason under Details, and "Turn off Docker for this project", after which
// the project works as an ordinary one. Last, the one-time offer inside a
// project that was made without Docker, answered "Not now".
//
// The computers are stand-ins (lib/fakeRunner.ts): no Docker, no container
// and no command is real. Set PROJECTS_SHOTS=<folder> to keep screenshots
// (dock-*.png).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { FakeRunner } from "../lib/fakeRunner";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `dock-${name}.png`) });
}

/** The merged layout's own pictures (merge-*.png), beside the others. */
async function mergeShot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `merge-${name}.png`) });
}

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/chat");
  await ready(page);
  return (await seen).headers()["authorization"];
}
const call = (page: Page, auth: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, data?: unknown): Promise<APIResponse> =>
  page.request.fetch(`/api${url}`, { method, headers: { Authorization: auth }, data });

const MODEL = "e2e-mock-tools";
const WHY_NOT = "Sysbox is not installed on this computer";

/** A real PNG whose pixels don't compress: big enough (about 300 KB) to go to the computer in more than one piece. */
function png(size = 320): Buffer {
  const row = size * 3 + 1;
  const raw = crypto.randomBytes(row * size);
  for (let y = 0; y < size; y++) raw[y * row] = 0; // each line's filter byte: none
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

test("a Docker project: the offer and its trade-off, services, a picture put in the project, and a computer that can't", async ({ dana }) => {
  test.setTimeout(300_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  // The computer the project lives on. Its sandbox engine hasn't started yet in this run, so it can't say yet whether Docker works.
  const pc = new FakeRunner(`e2e dock PC ${stamp}`, "shop-stack", {
    "README.md": "# Shop stack\n\nA shop with a database.\n",
    "compose.yaml": "services:\n  web:\n    build: .\n    ports: ['8080:80']\n  db:\n    image: postgres:17\n",
    "Dockerfile": "FROM nginx:alpine\n",
  });
  pc.docker = { available: false, reason: "it has not been looked at yet" };
  pc.commands["npm test"] = { out: ["> test\n", "3 passed\n"], exit: 0 };
  pc.services = [
    { service: "web", name: "shop-stack-web-1", state: "running", health: "", ports: [{ published: 8080, target: 80, protocol: "tcp" }] },
    { service: "db", name: "shop-stack-db-1", state: "running", health: "healthy", ports: [] },
    { service: "dns", name: "shop-stack-dns-1", state: "running", health: "", ports: [{ published: 5353, target: 53, protocol: "udp" }] },
  ];
  // A computer that says it can't make Docker sandboxes (for the hint on the new-project page).
  const pcNo = new FakeRunner(`e2e dock PC no ${stamp}`, "other-site", { "README.md": "# Other\n" });
  pcNo.docker = { available: false, reason: WHY_NOT };
  // A computer whose folder has Docker files, for a project made without Docker (the one-time offer inside it).
  const pc2 = new FakeRunner(`e2e dock PC two ${stamp}`, "blog-stack", { "README.md": "# Blog\n", "docker-compose.yml": "services: {}\n" });

  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e dock")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e dock PC")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
  };
  const pair = async (one: FakeRunner): Promise<string> => {
    const started = await one.askToPair();
    expect((await call(dana, auth, "POST", `/projects/runners/connect/code/${started.code}/approve`)).ok()).toBe(true);
    const id = await one.collect(started);
    await one.up();
    return id;
  };
  try {
    await tidy(); // an earlier run that stopped halfway
    expect((await call(dana, auth, "PUT", "/admin/usage/prices", { provider_id: mock.id, model_id: MODEL, input_usd_per_mtok: 1, output_usd_per_mtok: 2 })).ok()).toBe(true);
    await pair(pc);
    await pair(pcNo);
    const secondId = await pair(pc2);

    // ---- A. The new-project page: whether the chosen computer can, and the offer for a folder with Docker files.
    await dana.goto("/projects/new");
    await expect(dana.locator("#proj-computer")).toContainText(pcNo.name);
    await dana.locator("#proj-computer").selectOption({ label: `${pcNo.name} (connected)` });
    const kind = dana.getByTestId("new-docker");
    await expect(kind.getByTestId("docker-availability")).toHaveText(`Docker isn't available on ${pcNo.name} yet: ${WHY_NOT}`);
    await expect(kind.getByTestId("docker-switch")).toBeDisabled();
    await shot(dana, "01-new-project-not-available");
    // A computer that hasn't looked yet is only "not known yet": the switch stays.
    await dana.locator("#proj-computer").selectOption({ label: `${pc.name} (connected)` });
    await expect(kind.getByTestId("docker-availability")).toHaveText(`Not checked on ${pc.name} yet; it is checked when the sandbox first starts.`);
    await expect(kind.getByTestId("docker-switch")).toBeEnabled();
    await expect(kind.getByTestId("docker-switch")).not.toBeChecked();
    await expect(kind.getByTestId("docker-offer")).toHaveCount(0); // no folder yet

    // The folder has a compose file and a Dockerfile: Docker is offered, and nothing is switched by itself.
    await dana.getByTestId("known-folders").getByRole("button", { name: "shop-stack" }).click();
    const offer = kind.getByTestId("docker-offer");
    await expect(offer).toContainText("This folder has Docker files (", { timeout: 20_000 });
    await expect(offer).toContainText("compose.yaml");
    await expect(offer).toContainText("Dockerfile");
    await expect(offer).toContainText("Let this project use Docker?");
    await expect(kind.getByTestId("docker-switch")).not.toBeChecked();
    await expect(kind.getByTestId("docker-tradeoff")).toHaveCount(0);
    await shot(dana, "02-new-project-docker-offered");
    await offer.getByRole("button", { name: "Use Docker" }).click();
    // "Use Docker" only sets the switch, with the honest trade-off in view. The project is made by the owner's own click.
    await expect(kind.getByTestId("docker-switch")).toBeChecked();
    await expect(kind.getByTestId("docker-offer")).toHaveCount(0);
    const tradeoff = kind.getByTestId("docker-tradeoff");
    await expect(tradeoff).toContainText("in a Docker of the project's own. It can't see your computer's Docker or anything outside this folder.");
    await expect(tradeoff).toContainText("Promptly can no longer guarantee that agents' commands can't change this folder's git history (.git).");
    await expect(tradeoff).toContainText("Promptly's own saved points are kept outside the folder, so you can still rewind.");
    await expect(tradeoff).toContainText("\"Stop everything\" on the computer throws away the images that were built");
    await shot(dana, "03-new-project-docker-on");
    await dana.locator("#proj-name").fill(`E2e dock ${stamp}`);
    await dana.locator("#proj-new-model").selectOption({ label: "E2E Mock Tools (E2E Mock)" });
    await dana.locator("#proj-budget").fill("5");
    await dana.getByRole("button", { name: "Create project" }).click();
    await expect(dana).toHaveURL(/\/projects\/p\/[0-9a-f-]+/);
    const projectId = /\/projects\/p\/([0-9a-f-]+)/.exec(dana.url())![1];
    await expect(dana.getByText("Ask for something to be done in shop-stack")).toBeVisible();
    const made = await (await call(dana, auth, "GET", `/projects/${projectId}`)).json();
    expect(made.uses_docker).toBe(true);
    expect(made.docker_offer).toBe(false);
    // The offer was answered when the project was made: it is not asked again inside it.
    await expect(dana.getByTestId("docker-offer")).toHaveCount(0);

    // ---- B. A request runs, and the computer was asked for a Docker sandbox each time.
    const box = dana.locator("#proj-prompt");
    await box.fill("projloop: add a hello note and run the tests");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    const first = dana.getByTestId("turn").first();
    await expect(first).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    expect(pc.files["notes/hello.txt"]).toBe("hello from the agent\n");
    expect(pc.ensures.length).toBeGreaterThan(0);
    expect(pc.ensures.every((args) => args.docker === true), JSON.stringify(pc.ensures)).toBe(true);
    expect(pc.dockerKind).toBe(true);

    // ---- C. Project settings: the switch, and the compose services with what each publishes.
    await dana.getByTestId("open-settings").click();
    const settings = dana.getByTestId("project-settings");
    const dockerPart = settings.getByTestId("setup-docker");
    await expect(dockerPart.getByTestId("docker-switch")).toBeChecked();
    await expect(dockerPart.getByTestId("docker-switch")).toBeEnabled(); // nothing is being worked on
    await expect(dockerPart.getByTestId("docker-tradeoff")).toContainText("git history (.git)");
    const services = dockerPart.getByTestId("services");
    await expect(services.getByTestId("service")).toHaveCount(3, { timeout: 30_000 });
    await expect(services.getByTestId("service-name")).toHaveText(["db", "dns", "web"]);
    const web = services.getByTestId("service").filter({ hasText: "shop-stack-web-1" });
    await expect(web.getByTestId("service-state")).toHaveText("running");
    await expect(web).toContainText("port 8080 (80 inside)");
    await expect(services.getByTestId("service").filter({ hasText: "shop-stack-db-1" }).getByTestId("service-state")).toHaveText("running · healthy");
    await expect(services.getByTestId("service").filter({ hasText: "shop-stack-db-1" })).toContainText("Publishes no port, so there is nothing to preview.");
    await expect(services.getByTestId("service").filter({ hasText: "shop-stack-dns-1" })).toContainText("can't be previewed: it isn't a TCP port");
    // One Preview action in all: the TCP port from 1024 up.
    await expect(services.getByTestId("service-preview")).toHaveCount(1);
    await shot(dana, "04-settings-services");
    // Asked when it was opened, and again only on Refresh.
    expect(pc.asked.filter((m) => m.op === "preview.services").length).toBe(1);
    pc.services = pc.services!.map((s) => (s.service === "web" ? { ...s, state: "exited" } : s));
    await services.getByTestId("services-refresh").click();
    await expect(web.getByTestId("service-state")).toHaveText("exited", { timeout: 30_000 });
    expect(pc.asked.filter((m) => m.op === "preview.services").length).toBe(2);
    pc.services = pc.services!.map((s) => (s.service === "web" ? { ...s, state: "running" } : s));

    // ---- C2. "Preview" on a service is the real thing: the live preview opens on its published port, in the Preview pane.
    // (What "web" and a second service answer on the sandbox's own loopback.)
    pc.preview.apps[8080] = () => ({ body: '<!doctype html><meta charset="utf-8"><h1 id="title">The shop, from compose</h1>' });
    pc.preview.apps[9000] = () => ({ body: '<!doctype html><meta charset="utf-8"><h1 id="title">The admin, from compose</h1>' });
    await web.getByRole("button", { name: "Preview web on port 8080" }).click();
    await expect(dana.getByTestId("project-settings")).toHaveCount(0); // the settings step aside for it
    const side = dana.getByTestId("side-panel");
    await expect(side).toHaveAttribute("data-side", "preview");
    // (Opened on this computer, a preview has an address of its own: the pane's frame holds Promptly's small framing page, and that frames the app.)
    const frame = dana.frameLocator('[data-testid="preview-frame"]').frameLocator("iframe");
    await expect(dana.getByTestId("preview-address")).toHaveAttribute("data-address", "own");
    await expect(frame.locator("#title")).toHaveText("The shop, from compose", { timeout: 30_000 });
    expect(pc.preview.opened.at(-1)).toMatchObject({ port: 8080 });
    expect(pc.preview.opened.at(-1)).not.toHaveProperty("command");
    const pane = dana.getByTestId("preview");
    await expect(pane).toContainText("Port 8080 in the sandbox");
    // The services are one press away in the pane, and say which one is showing.
    pc.services = [...pc.services!, { service: "admin", name: "shop-stack-admin-1", state: "running", health: "", ports: [{ published: 9000, target: 9000, protocol: "tcp" }] }];
    await pane.getByTestId("preview-services-toggle").click();
    const inPane = pane.getByTestId("preview-services").getByTestId("services");
    await expect(inPane.getByTestId("service")).toHaveCount(4, { timeout: 30_000 });
    await expect(inPane.getByTestId("service").filter({ hasText: "shop-stack-web-1" }).getByTestId("service-showing")).toHaveText("Showing in the preview");
    await mergeShot(dana, "06-docker-services-in-the-preview-pane");
    // Another service: the pane switches to it (one preview at a time: the first is closed, the other opened).
    await inPane.getByRole("button", { name: "Preview admin on port 9000" }).click();
    await expect(frame.locator("#title")).toHaveText("The admin, from compose", { timeout: 30_000 });
    expect(pc.preview.opened.at(-1)).toMatchObject({ port: 9000 });
    await expect(inPane.getByTestId("service").filter({ hasText: "shop-stack-admin-1" }).getByTestId("service-showing")).toHaveText("Showing in the preview");
    await expect(inPane.getByTestId("service").filter({ hasText: "shop-stack-web-1" }).getByRole("button", { name: "Preview web on port 8080" })).toHaveText("Show this instead");
    await mergeShot(dana, "07-docker-switched-to-another-service");
    // Stopped: nothing is running, and the services are offered right there.
    await pane.getByTestId("preview-stop").click();
    await expect(pane).toContainText("Nothing is running yet.");
    await expect(pane.getByTestId("preview-services").getByTestId("service")).toHaveCount(4, { timeout: 30_000 });
    await expect(pane.getByTestId("preview-services").getByTestId("service-preview")).toHaveCount(2);
    await mergeShot(dana, "08-docker-nothing-running-services-offered");
    // Shown again from there, so one is open for what comes next; then back to the crew beside the conversation.
    await pane.getByTestId("preview-services").getByRole("button", { name: "Preview web on port 8080" }).click();
    await expect(frame.locator("#title")).toHaveText("The shop, from compose", { timeout: 30_000 });
    await dana.getByTestId("side-crew").click();
    await expect(side).toHaveAttribute("data-side", "crew");
    pc.services = pc.services!.filter((s) => s.service !== "admin");

    // ---- D. A picture, put in the project: it goes to the computer in pieces and arrives byte for byte.
    const logo = png();
    const logoSha = crypto.createHash("sha256").update(logo).digest("hex");
    await box.fill("projloop: here is the logo, a picture of a red box");
    await dana.getByTestId("attach-input").setInputFiles([{ name: "logo.png", mimeType: "image/png", buffer: logo }]);
    const pic = dana.getByTestId("attachment-tray").getByTestId("attachment").filter({ hasText: "logo.png" });
    await expect(pic.getByTestId("attachment-how")).toContainText("picture", { timeout: 30_000 });
    // This model takes no pictures: the owner says to send it anyway. Putting it in the folder is a separate choice.
    await pic.getByTestId("send-unseen").click();
    await expect(pic.getByTestId("put-not")).toHaveCount(0);
    await expect(pic).not.toContainText("only text files");
    await pic.getByTestId("put-offer").click();
    await expect(pic.getByTestId("put-path")).toHaveValue("attachments/logo.png");
    await pic.getByTestId("put-path").fill("assets/logo.png");
    await pic.getByTestId("put-confirm").click();
    await expect(pic.getByTestId("put-set")).toContainText("Will be put in the project at assets/logo.png when you send.");
    await shot(dana, "05-picture-to-put");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dana.getByTestId("turn")).toHaveCount(2, { timeout: 30_000 });
    const second = dana.getByTestId("turn").nth(1);
    await expect(second).toHaveAttribute("data-status", "done", { timeout: 90_000 });
    // In the stand-in's folder: the same bytes, through the put ops (not the text write), in more than one piece.
    expect(pc.putFiles.map((f) => [f.path, f.bytes, f.sha256, f.sandbox])).toEqual([["assets/logo.png", logo.length, logoSha, "own"]]);
    expect(pc.putFiles[0].pieces).toBeGreaterThan(1);
    expect(pc.bytes("assets/logo.png")?.equals(logo)).toBe(true);
    expect(Object.keys(pc.files).some((p) => p.includes(".promptly-put-"))).toBe(false);
    const putOps = pc.asked.filter((m) => m.op.startsWith("fs.put_")).map((m) => m.op);
    expect(putOps[0]).toBe("fs.put_begin");
    expect(putOps[putOps.length - 1]).toBe("fs.put_end");
    expect(pc.asked.some((m) => m.op === "fs.write" && m.args?.path === "assets/logo.png")).toBe(false);
    // On the page: the chip says where it was put, the log says it was, and it is one of this request's changes.
    await expect(second.getByTestId("sent-attachment").filter({ hasText: "logo.png" })).toContainText("put in the project at assets/logo.png");
    // (The work is folded into one quiet line, and its steps into "N steps" lines: open them to read it.)
    await second.getByTestId("activity-toggle").click();
    for (let i = 0; i < 12; i++) {
      const closed = second.locator('[data-testid="steps-toggle"][aria-expanded="false"]');
      if ((await closed.count()) === 0) break;
      await closed.first().click();
    }
    await expect(second).toContainText("Put logo.png in the project at assets/logo.png.");
    await expect(second.getByTestId("changes")).toContainText("assets/logo.png");
    await expect(second.getByTestId("chip-putting")).toHaveCount(0);
    await shot(dana, "06-picture-put");

    // ---- E. The computer can't make Docker sandboxes: a plain failure, its reason under Details, and the way out.
    pc.dockerUnavailable = WHY_NOT;
    await box.fill("projloop: once more");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    const third = dana.getByTestId("turn").nth(2);
    await expect(third).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
    const broke = third.getByTestId("summary");
    await expect(broke).toHaveAttribute("data-state", "failed");
    await expect(broke).toContainText("Docker"); // the server's own plain sentence
    await broke.getByTestId("summary-state").click();
    await broke.getByTestId("error-detail").locator("summary").click();
    await expect(broke.getByTestId("error-detail")).toContainText(`Docker isn't available on this computer's sandbox engine: ${WHY_NOT}.`);
    await expect(broke.getByTestId("not-started")).toContainText("The sandbox never started, so nothing was run and nothing in the folder was touched.");
    const off = broke.getByTestId("docker-off");
    await expect(off.getByRole("button", { name: "Turn off Docker for this project" })).toBeVisible();
    await broke.scrollIntoViewIfNeeded();
    await shot(dana, "07-docker-not-available");
    await off.getByRole("button", { name: "Turn off Docker for this project" }).click();
    const sure = off.getByTestId("docker-confirm");
    await expect(sure).toContainText("Turn off Docker for this project?");
    await expect(sure).toContainText("The sandbox is made again. Your folder is not touched.");
    await expect(sure).toContainText("the images and volumes built inside it are thrown away");
    await shot(dana, "08-turn-off-docker-question");
    await sure.getByTestId("docker-confirm-yes").click();
    await expect(dana.getByTestId("docker-off")).toHaveCount(0, { timeout: 30_000 });
    // The preview that was open went with the old sandbox, and the page says so.
    await expect(dana.getByText("The preview was stopped; start it again when you want to see the project.")).toBeVisible();
    expect(pc.preview.open).toBeNull();
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).uses_docker).toBe(false);
    // As an ordinary project it works on that computer, and the computer was told the kind changed.
    await box.fill("projloop: again, as an ordinary project");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    const fourth = dana.getByTestId("turn").nth(3);
    await expect(fourth).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    expect(pc.ensures[pc.ensures.length - 1].docker === true).toBe(false);
    expect(pc.dockerKind).toBe(false);
    // In settings: the switch is off, an ordinary project lists no services, and turning it on asks first.
    await dana.getByTestId("open-settings").click();
    const again = dana.getByTestId("project-settings").getByTestId("setup-docker");
    await expect(again.getByTestId("docker-switch")).not.toBeChecked();
    await expect(again.getByTestId("services")).toHaveCount(0);
    await again.getByTestId("docker-switch").click();
    await expect(again.getByTestId("docker-confirm")).toContainText("Turn on Docker for this project?");
    await expect(again.getByTestId("docker-confirm")).toContainText("Anything running in the sandbox stops.");
    await expect(again.getByTestId("docker-confirm").getByTestId("docker-tradeoff")).toContainText("git history (.git)");
    await shot(dana, "09-settings-turn-on-question");
    await again.getByTestId("docker-confirm-no").click();
    await expect(again.getByTestId("docker-switch")).not.toBeChecked();
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).uses_docker).toBe(false);
    await dana.keyboard.press("Escape");

    // ---- F. A project made without Docker in a folder that has Docker files: offered once inside it, and "Not now" ends it.
    const picked = await (await call(dana, auth, "POST", `/projects/runners/${secondId}/pick-folder`)).json();
    const plain = await call(dana, auth, "POST", "/projects", { name: `E2e dock two ${stamp}`, runner_id: secondId, folder_id: picked.folder.id, budget_micros: 5_000_000, model: { provider_id: mock.id, model_id: MODEL } });
    expect(plain.status(), await plain.text()).toBe(201);
    const plainId = (await plain.json()).id as string;
    expect((await (await call(dana, auth, "GET", `/projects/${plainId}`)).json()).docker_offer).toBe(true);
    await dana.goto(`/projects/p/${plainId}`);
    await ready(dana);
    const card = dana.getByTestId("docker-offer");
    await expect(card).toContainText("This folder has Docker files (docker-compose.yml). Let this project use Docker?", { timeout: 30_000 });
    await shot(dana, "10-offer-inside-a-project");
    // "Use Docker" asks first; backing out leaves the offer as it was.
    await card.getByRole("button", { name: "Use Docker" }).click();
    await expect(card.getByTestId("docker-confirm")).toContainText("Turn on Docker for this project?");
    await card.getByTestId("docker-confirm-no").click();
    await card.getByRole("button", { name: "Not now" }).click();
    await expect(dana.getByTestId("docker-offer")).toHaveCount(0, { timeout: 15_000 });
    const after = await (await call(dana, auth, "GET", `/projects/${plainId}`)).json();
    expect(after.docker_offer).toBe(false);
    expect(after.uses_docker).toBe(false);
    await dana.reload();
    await ready(dana);
    await expect(dana.getByText("Ask for something to be done in blog-stack")).toBeVisible({ timeout: 30_000 });
    await expect(dana.getByTestId("docker-offer")).toHaveCount(0);
    expect(pc2.ensures.some((args) => args.docker === true)).toBe(false);
  } finally {
    pc.down();
    pcNo.down();
    pc2.down();
    await tidy();
    await call(dana, auth, "DELETE", `/admin/usage/prices/${mock.id}/${MODEL}`);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true });
  }
});
