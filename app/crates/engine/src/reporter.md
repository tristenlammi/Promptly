# Reporting an app's own faults

An app built here can report its own crashes and errors as issues on its GitHub repository.
Promptly Projects reads them into the project's Issues panel and proposes a fix for each.

## What a report must look like

- It is an issue on the project's repository with the label `app-report` (or the label set in
  the project's setup). Only people who maintain the repository can put a label on an issue,
  which is what tells the app's own reports from anyone else's.
- Its body carries this mark on a line of its own:

      <!-- promptly-report v1 fingerprint=<fingerprint> version=<app version> count=<times seen> -->

  The fingerprint is the same for the same fault every time (a hash of the error's type and
  the top frames of its stack, never of anything a user typed). Letters, digits, `.`, `_`,
  `-` and `+` only.
- After the mark: the error's message and its stack trace, in a code block. Nothing else.
- The title: `[app-report] <error type>: <first line of the message>`.
- The same fault again does not open a second issue: the reporter finds the open issue with
  that fingerprint, raises `count` in its mark, and leaves it at that.

## What a report must never hold

Issues on a public repository are public, and every report is read by an AI agent.

- No request bodies, form fields, query strings, headers, cookies or tokens.
- No names, e-mail addresses, IP addresses or user ids.
- No environment variables.
- The error message itself only when it is the program's own words. A message built from
  what a user typed is cut down to the error's type.

## Where the reporter may run

Opening an issue needs a token, and a token in code that is shipped to users is a token
given away.

- **On a server** (a web backend, a worker, a scheduled job): yes. Give it a fine-grained
  GitHub token that can do one thing, read and write issues on this one repository, as a
  secret in the host's settings (`REPORT_GITHUB_TOKEN`), never in the code or the repository.
- **In a browser, a desktop app or a phone app**: never directly. Send the error to the
  app's own server, which reports it as above.

## A reporter to start from (Node, server side)

```js
// report.js: call install() once at start-up.
import crypto from "node:crypto";

const REPO = process.env.REPORT_GITHUB_REPO; // "owner/name"
const TOKEN = process.env.REPORT_GITHUB_TOKEN; // issues: read and write, this repository only
const VERSION = process.env.APP_VERSION ?? "0";
const LABEL = "app-report";
const sent = new Map(); // fingerprint -> when, so a storm of one fault is one report

function fingerprintOf(error) {
  const frames = String(error?.stack ?? "")
    .split("\n")
    .slice(1, 5)
    .map((l) => l.trim().replace(/:\d+:\d+\)?$/, ""))
    .join("|");
  return crypto.createHash("sha1").update(`${error?.name}|${frames}`).digest("hex").slice(0, 16);
}

async function gh(path, init) {
  const r = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json" },
  });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return r.json();
}

export async function report(error) {
  if (!REPO || !TOKEN) return;
  const fingerprint = fingerprintOf(error);
  const last = sent.get(fingerprint) ?? 0;
  if (Date.now() - last < 60 * 60 * 1000) return; // at most once an hour for one fault
  sent.set(fingerprint, Date.now());
  try {
    const open = await gh(`/repos/${REPO}/issues?state=open&labels=${LABEL}&per_page=100`);
    const mark = (count) => `<!-- promptly-report v1 fingerprint=${fingerprint} version=${VERSION} count=${count} -->`;
    const stack = String(error?.stack ?? error).slice(0, 6000);
    const body = (count) => `${mark(count)}\n\n\`\`\`\n${stack}\n\`\`\`\n`;
    const same = open.find((i) => i.body?.includes(`fingerprint=${fingerprint} `));
    if (same) {
      const count = Number(/count=(\d+)/.exec(same.body)?.[1] ?? 1) + 1;
      await gh(`/repos/${REPO}/issues/${same.number}`, { method: "PATCH", body: JSON.stringify({ body: body(count) }) });
    } else {
      const title = `[app-report] ${error?.name ?? "Error"}`;
      await gh(`/repos/${REPO}/issues`, { method: "POST", body: JSON.stringify({ title, body: body(1), labels: [LABEL] }) });
    }
  } catch {
    // Reporting a fault must never be a fault of its own.
  }
}

export function install() {
  process.on("uncaughtException", (e) => void report(e));
  process.on("unhandledRejection", (e) => void report(e instanceof Error ? e : new Error(String(e))));
}
```

The title above deliberately leaves the message out: it is the part most likely to hold
something a user typed. Add it only for errors whose messages are the program's own.

For another language, keep to the same rules: the label, the mark, the fingerprint from the
error's type and top frames, one issue for one fault, nothing personal.
