/**
 * What Promptly for Windows' browser has this page do for it, because this
 * page is signed in and the app is not: keep a recipe, a clip or a PDF, and
 * look up exchange rates or a translation, and use the person's apps for the
 * address box and the chat beside the page (`find`: the names of notes and files that fit;
 * `POST /api/clips/apps`: a short list of tools, and a
 * change comes back as a question first; `place: "projects"` is for the agents
 * of the app's projects, which get a list of their own). It also lets the app's own vault in,
 * takes one of the person's devices off their list, and gets a ticket for
 * using the models on their other computers.
 *
 * The app's shell calls `window.__promptlyDesktopKeep(kind, body)`
 * (`app/shell/src-tauri/src/web/keep.rs`). It is a short, fixed list; what
 * comes back is always `{ ok, … }`, never a rejection.
 */
import { filesApi } from "@/api/files";
import { apiClient } from "@/api/client";

export type KeepAnswer = { ok: true; data: unknown } | { ok: false; status: number; error: string };

const HOOK = "__promptlyDesktopKeep";
const PDF_MAX = 40 * 1024 * 1024;

type Body = Record<string, unknown>;

function pdfFile(b: Body): File {
  const raw = atob(String(b.data ?? ""));
  if (!raw.startsWith("%PDF") || raw.length > PDF_MAX) throw new Error("That page is too large to save as a PDF.");
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  // eslint-disable-next-line no-control-regex
  const name = String(b.title ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return new File([bytes], `${name || "Page"}.pdf`, { type: "application/pdf", lastModified: Date.now() });
}

/** The vault inside the app asks to be let in, as the Passwords extension does at any Promptly.
 *  Here it's the app that asks, for its own, so there's no code to compare. */
async function letVaultIn(b: Body): Promise<unknown> {
  const code = String(b.code ?? "");
  if (!/^[A-Za-z0-9-]{4,32}$/.test(code)) throw new Error("That isn't a code.");
  await apiClient.post(`/passwords/connect/code/${encodeURIComponent(code)}/approve`, undefined, { timeout: 20_000 });
  return {};
}

type Found = { kind: "note" | "file"; title: string; where: string; href: string };

/** Notes and files for what is typed in the address box: a few, by name and content, as links. */
async function find(b: Body): Promise<{ found: Found[] }> {
  const q = String(b.text ?? "").trim().slice(0, 100);
  if (q.length < 3) return { found: [] };
  const [notes, files] = await Promise.allSettled([
    apiClient.get<{ notes: { id: string; title?: string | null; snippet?: string | null }[] }>("/notes", { params: { q, limit: 3 }, timeout: 6_000 }),
    filesApi.search(q, "mine", 3, true),
  ]);
  const found: Found[] = [];
  // Notes can be turned off for somebody; the files are found all the same.
  if (notes.status === "fulfilled") for (const n of notes.value.data.notes.slice(0, 3)) found.push({ kind: "note", title: n.title || n.snippet || "Note", where: "Notes", href: `/notes/n/${n.id}` });
  if (files.status === "fulfilled") for (const h of files.value.hits.slice(0, 3)) found.push({ kind: "file", title: h.file.filename, where: h.breadcrumb ?? "Files", href: `/files/f/${h.file.id}` });
  return { found };
}

const KINDS: Record<string, (body: Body) => Promise<unknown>> = {
  recipe: async (b) => (await apiClient.post("/items/k/mealplan/save", b, { timeout: 60_000 })).data,
  clip: async (b) => (await apiClient.post("/clips", b, { timeout: 30_000 })).data,
  find,
  rates: async () => (await apiClient.get("/clips/rates", { timeout: 20_000 })).data,
  translate: async (b) => (await apiClient.post("/clips/translate", b, { timeout: 70_000 })).data,
  // A web page, a piece at a time: lines of text in, the same lines in the other language back.
  "translate-page": async (b) => (await apiClient.post("/clips/translate-page", b, { timeout: 70_000 })).data,
  apps: async (b) => (await apiClient.post("/clips/apps", { tool: String(b.tool ?? ""), args: b.args ?? {}, allowed: b.allowed === true, ...(b.place === "projects" ? { place: "projects" } : {}) }, { timeout: 32_000 })).data,
  "vault-connect": letVaultIn,
  "device-remove": async (b) => {
    const id = String(b.id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("That isn't a device.");
    await apiClient.delete(`/passwords/devices/${id}`, { timeout: 20_000 });
    return {};
  },
  // One connection to the person's other computers, for the chat beside the page.
  borrow: async () => (await apiClient.post("/computer-models/borrow", undefined, { timeout: 15_000 })).data,
  whoami: async () => ({ id: (await apiClient.get<{ id: string }>("/auth/me", { timeout: 5_000 })).data.id }),
  pdf: async (b) => {
    const f = await filesApi.upload("mine", pdfFile(b), null);
    return { to: "pdf", id: f.id, title: f.filename, href: `/files/f/${f.id}` };
  },
};

function why(e: unknown): { status: number; error: string } {
  const r = (e as { response?: { status?: number; data?: { detail?: unknown } } }).response;
  const status = r?.status ?? 0;
  const detail = r?.data?.detail;
  if (typeof detail === "string" && detail && status !== 404) return { status, error: detail };
  if (status === 404 || status === 405) return { status, error: "Your Promptly server doesn't have this yet, or it is turned off there." };
  if (status === 401) return { status, error: "Sign in on the Promptly side first." };
  if (status === 422) return { status, error: "Your Promptly server couldn't use that." };
  if (r) return { status, error: `Your Promptly server said no (${status}).` };
  if ((e as { isAxiosError?: boolean }).isAxiosError) return { status, error: "Your Promptly server didn't answer." };
  return { status, error: e instanceof Error ? e.message : "That didn't work." };
}

/** Exported for the tests; the app goes through the hook. */
export async function keep(kind: unknown, body: unknown): Promise<KeepAnswer> {
  const run = typeof kind === "string" && Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
  if (!run) return { ok: false, status: 0, error: "Your Promptly server doesn't have this yet." };
  try {
    return { ok: true, data: await run(body && typeof body === "object" ? (body as Body) : {}) };
  } catch (e) {
    return { ok: false, ...why(e) };
  }
}

/** Only while somebody is signed in. Returns the undo. */
export function offerKeeping(): () => void {
  const w = window as unknown as Record<string, unknown>;
  w[HOOK] = keep;
  return () => {
    if (w[HOOK] === keep) delete w[HOOK];
  };
}
