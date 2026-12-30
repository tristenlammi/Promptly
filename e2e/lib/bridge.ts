import { execFileSync } from "node:child_process";

import { BACKEND } from "./stack";

/** The pretend Messenger of a stack started with
 *  `scripts/stack.sh up <name> --with pretend-bridge` (backend/tests/pretend_bridge.py):
 *  made-up people, and nothing of it reaches the internet. */
const BRIDGE = BACKEND.replace(/-Backend$/, "-BridgeMessenger");

const CODE = `
import json, sys, urllib.request
secret = json.load(open("/data/config.yaml"))["provisioning"]["shared_secret"]
r = urllib.request.Request(f"http://127.0.0.1:29319/pretend/{sys.argv[1]}", data=sys.argv[2].encode(), headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json"})
print(urllib.request.urlopen(r).read().decode())
`;

/** Something happens over there, for the chats of this Promptly user. */
export function overThere(userId: string, what: string, body: Record<string, unknown> = {}): { id?: string; events?: { type: string; content: Record<string, unknown> }[]; ephemeral?: unknown[] } {
  const input = JSON.stringify({ user: `@u_${userId.replaceAll("-", "")}:promptly`, ...body });
  return JSON.parse(execFileSync("docker", ["exec", "-i", BRIDGE, "python", "-", what, input], { input: CODE, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }));
}

/** Never the real one: only a pretend bridge answers this. */
export function pretendBridge(): boolean {
  try {
    overThere("0", "set");
    return true;
  } catch {
    return false;
  }
}
