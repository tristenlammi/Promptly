// Talks to the running docker stack: starts the fake model next to it and
// runs the seed script inside the backend container. Nothing here changes
// the stack's own containers or config.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const E2E_ROOT = path.resolve(here, "..");
// scripts/stack.sh points these at a stack's own containers (and a per-stack
// .auth folder), so two stacks' runs never share a fake model or sign-ins.
export const AUTH_DIR = process.env.E2E_AUTH_DIR ?? path.join(E2E_ROOT, ".auth");
export const RUN_FILE = path.join(AUTH_DIR, "run.json");

export const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:8091";
export const BACKEND = process.env.E2E_BACKEND_CONTAINER ?? "Promptly-Backend";
const IMAGE = process.env.E2E_BACKEND_IMAGE ?? "promptly-backend:local";
const NETWORK = process.env.E2E_NETWORK ?? "promptly";
export const MOCK = process.env.E2E_MOCK_CONTAINER ?? "promptly-e2e-mock";

export type SeededUser = { id: string; email: string; username: string; refresh_token: string };
export type RunInfo = {
  provider_id: string;
  password: string;
  users: { alice: SeededUser; bob: SeededUser; carol: SeededUser; dana: SeededUser };
};

function docker(args: string[], input?: string): string {
  return execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function startMockModel(): void {
  try {
    docker(["rm", "-f", MOCK]);
  } catch {
    /* wasn't running */
  }
  // Copied in, not mounted: nothing in the container can reach this folder.
  docker(["create", "--name", MOCK, "--network", NETWORK, "--entrypoint", "python", IMAGE, "/mock/server.py"]);
  docker(["cp", path.join(E2E_ROOT, "mock-llm"), `${MOCK}:/mock`]);
  docker(["start", MOCK]);
  // Ready = the backend can reach it by name, which is the path chat takes.
  const probe = `import urllib.request; urllib.request.urlopen("http://${MOCK}:8000/v1/models", timeout=2)`;
  for (let i = 0; i < 30; i++) {
    try {
      docker(["exec", BACKEND, "python", "-c", probe]);
      return;
    } catch {
      execFileSync(process.execPath, ["-e", "setTimeout(()=>{},500)"]);
    }
  }
  throw new Error(`The fake model (${MOCK}) never became reachable from ${BACKEND}.`);
}

export function stopMockModel(): void {
  try {
    docker(["rm", "-f", MOCK]);
  } catch {
    /* already gone */
  }
}

export function seed(action: "setup" | "teardown", env: Record<string, string> = {}): any {
  const script = fs.readFileSync(path.join(E2E_ROOT, "seed", "seed.py"), "utf8");
  const envArgs = Object.entries({ E2E_ACTION: action, E2E_MOCK_URL: `http://${MOCK}:8000/v1`, ...env }).flatMap(
    ([k, v]) => ["-e", `${k}=${v}`],
  );
  const out = docker(["exec", "-i", ...envArgs, BACKEND, "python", "-"], script);
  const line = out.split(/\r?\n/).find((l) => l.startsWith("E2E_RESULT "));
  if (!line) throw new Error(`Seed (${action}) printed no result:\n${out}`);
  return JSON.parse(line.slice("E2E_RESULT ".length));
}

export function readRun(): RunInfo {
  return JSON.parse(fs.readFileSync(RUN_FILE, "utf8"));
}

export function storageStateFile(user: keyof RunInfo["users"]): string {
  return path.join(AUTH_DIR, `${user}.json`);
}

/** The last chat request the fake model received (its full JSON body). */
export function lastModelRequest(): any {
  const read = `import urllib.request,sys; sys.stdout.write(urllib.request.urlopen("http://localhost:8000/last-request", timeout=5).read().decode())`;
  return JSON.parse(docker(["exec", MOCK, "python", "-c", read]));
}

/** Big uploads, imports and note attachments go through tusd, whose hooks the
 *  backend only answers when both were started with TUS_HOOK_SECRET
 *  (./update.sh and update.ps1 make it). A stack without one refuses every
 *  resumable upload with a 500, which says nothing about the code under test. */
export function resumableUploadsReady(): boolean {
  try {
    const out = execFileSync(
      "docker",
      ["exec", BACKEND, "python", "-c", "from app.config import get_settings; print('yes' if (get_settings().TUS_HOOK_SECRET or '') else 'no')"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return !out.includes("no");
  } catch {
    return true; // can't tell: let the test run and say what it finds
  }
}
export const NO_RESUMABLE_UPLOADS =
  "this stack has no TUS_HOOK_SECRET, so its upload service refuses every resumable upload (run update.ps1 or ./update.sh once, then recreate backend and tusd)";

/** Answering a form by its link is limited to 10 a minute per address, and
 *  the whole suite is one address standing in for many people: the forms
 *  specs, back to back, ran into each other's limit. Start a spec's test
 *  with a clean count (the limit itself has its own backend tests). */
export function forgetFormSubmits(): void {
  const py = `
import asyncio
from redis.asyncio import from_url
from app.config import get_settings
async def main():
    r = from_url(get_settings().REDIS_URL)
    async for k in r.scan_iter(match="*form_submit*"):
        await r.delete(k)
    await r.aclose()
asyncio.run(main())
`;
  execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], { input: py, stdio: ["pipe", "pipe", "pipe"] });
}

/** Run ``body`` (the inside of an async function with a database session
 *  ``db`` and SQLAlchemy's ``text``) in the backend, for what only time
 *  brings: somebody who joined days ago, a limit another spec used up. */
export function inBackend(body: string): void {
  const py = `
import asyncio
import app.db_models  # noqa: F401
from redis.asyncio import from_url
from sqlalchemy import text
from app.config import get_settings
from app.database import SessionLocal
async def main():
    redis = from_url(get_settings().REDIS_URL)
    async with SessionLocal() as db:
${body.replace(/^/gm, "        ")}
        await db.commit()
    await redis.aclose()
asyncio.run(main())
`;
  docker(["exec", "-i", BACKEND, "python", "-"], py);
}
