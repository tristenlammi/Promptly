import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Attached, Attachment, Step, Turn } from "@/api/projects";

import { AttachmentTray, blocked, cleanPutPath, cutWords, fromSent, readWords, SentAttachments, sizeWords, toWire, type Pending } from "./attach";
import { AgentMessageBox } from "./crew";
import { REWIND_LIMITS, rewindLabel, RewindQuestion, rewindTitle, UndoRewindBar, type RewindTarget } from "./rewind";
import { TurnView } from "./work";
import { activity } from "./workWords";

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(el);
const words = (el: ReactElement) =>
  draw(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });
const file = (over: Partial<Attachment> = {}): Attachment => ({
  id: "a1",
  name: "plan.pdf",
  mime: "application/pdf",
  size: 48_000,
  kind: "document",
  pages: 4,
  chars: 9000,
  cut: false,
  read_chars: 9000,
  can_put: true,
  default_path: "attachments/plan.pdf",
  ...over,
});
const ready = (over: Partial<Pending> = {}): Pending => ({ key: "k1", name: "plan.pdf", state: "ready", file: file(), ...over });
const picture = (over: Partial<Pending> = {}): Pending => ready({ key: "k2", name: "shot.png", file: file({ id: "a2", name: "shot.png", kind: "image", mime: "image/png", pages: null, chars: null, read_chars: null, can_put: true, put_as: "file", default_path: "attachments/shot.png" }), ...over });
const TURN: Turn = {
  id: "t1",
  thread_id: "th1",
  seq: 1,
  prompt: "Build the page",
  status: "done",
  pause_reason: null,
  model: { provider_id: "pr", model_id: "test-model" },
  check_command: null,
  has_checkpoint: true,
  rewound: false,
  summary: null,
  created_at: null,
  finished_at: null,
};
const turnView = (over: Partial<Parameters<typeof TurnView>[0]> = {}) => (
  <TurnView turn={TURN} steps={[]} output={{}} writing={undefined} gate={null} online computerName="Sam's PC" budgetMicros={5_000_000} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} {...over} />
);

describe("files on a message", () => {
  it("says how each was read, in a few words", () => {
    expect(readWords({ kind: "document", pages: 4, chars: 9000, cut: false })).toBe("read as text, 4 pages");
    expect(readWords({ kind: "document", pages: 1, cut: false })).toBe("read as text, 1 page");
    expect(readWords({ kind: "document", pages: null, cut: true })).toBe("read as text · cut to size");
    expect(readWords({ kind: "image" })).toBe("picture");
    expect(readWords({ kind: "image" }, false)).toBe("picture: this model can't see it");
    expect(readWords({ kind: "image", unseen: true })).toBe("a picture the AI cannot see; described by you");
    expect(readWords({ kind: "image", hand: true })).toBe("a picture for a crew member that can see");
    expect(readWords({ kind: "file" })).toBe("not read: only its name goes to the AI");
    expect(sizeWords(900)).toBe("900 B");
    expect(sizeWords(48_000)).toBe("47 KB");
    expect(sizeWords(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("says what was cut when a document is over the cap", () => {
    expect(cutWords(file())).toBeNull();
    expect(cutWords(file({ cut: true, chars: 240_000, read_chars: 60_000 }))).toBe("This is long: the AI is given the first 60,000 of its 240,000 characters. The rest was cut.");
    expect(cutWords(file({ cut: true, chars: null, read_chars: null }))).toBe("This is long: only the first part of it is given to the AI.");
  });

  it("only takes a place inside the project folder", () => {
    expect(cleanPutPath(" attachments\\notes.txt ")).toBe("attachments/notes.txt");
    for (const bad of ["", "/etc/x", "../x", "a/../b", "C:/x", "a//b", ".git/config", "./x"]) expect(cleanPutPath(bad)).toBeNull();
  });

  it("sends each file's id with what the owner chose for it, and holds the message while one isn't settled", () => {
    const items = [ready({ put: "docs/plan.pdf" }), picture({ mode: "unseen" }), ready({ key: "k3", state: "failed", file: undefined, error: "no" })];
    expect(toWire(items)).toEqual([{ id: "a1", put_path: "docs/plan.pdf" }, { id: "a2", unseen_ok: true }]);
    expect(toWire([picture({ mode: "hand" })])).toEqual([{ id: "a2", hand: true }]);
    expect(blocked([ready()], true)).toBeNull();
    expect(blocked([ready({ state: "sending", file: undefined })], true)).toBe("A file is still being sent to Promptly.");
    expect(blocked(items, true)).toBe("Take away the file that couldn't be attached first.");
    // A picture and a model that can't see: said before anything is sent.
    expect(blocked([picture()], false)).toBe("Choose what to do with the picture first.");
    expect(blocked([picture({ mode: "unseen" })], false)).toBeNull();
    expect(blocked([picture()], true)).toBeNull();
  });

  it("puts a sent message's files back in the box as they were (a rewind)", () => {
    const sent: Attached[] = [
      { id: "a1", name: "plan.pdf", kind: "document", pages: 4, cut: false, put: "docs/plan.pdf" },
      { id: "a2", name: "shot.png", kind: "image", unseen: true },
    ];
    const back = fromSent(sent);
    expect(back.map((b) => [b.state, b.file?.id, b.put, b.mode])).toEqual([
      ["ready", "a1", "docs/plan.pdf", null],
      ["ready", "a2", null, "unseen"],
    ]);
    expect(toWire(back)).toEqual([{ id: "a1", put_path: "docs/plan.pdf" }, { id: "a2", unseen_ok: true }]);
  });

  it("draws the box's files: how each was read, the offer to put it in the project, and what to do with a picture the model can't see", () => {
    const text = words(<AttachmentTray items={[ready(), picture()]} sees={false} crewSees={["Gemini Pro"]} onRemove={noop} onChange={noop} />);
    expect(text).toContain("plan.pdf read as text, 4 pages · 47 KB");
    expect(text).toContain("Put this in the project");
    expect(text).toContain("The model this goes to can't see pictures. What should happen with this one?");
    expect(text).toContain("Send it anyway, and I'll describe it");
    expect(text).toContain("Let Gemini Pro look at it");
    // Any file can be put in the project now, a picture too: nothing says "only text files".
    expect(text.match(/Put this in the project/g)).toHaveLength(2);
    expect(text).not.toContain("only text files");
    // No crew member sees either: the way out is another model.
    expect(words(<AttachmentTray items={[picture()]} sees={false} onRemove={noop} onChange={noop} onChooseModel={noop} />)).toContain("Choose a model that can see");
    // A model that sees: no warning at all.
    expect(words(<AttachmentTray items={[picture()]} sees onRemove={noop} onChange={noop} />)).not.toContain("can't see pictures");
    // Once a place is confirmed it is said, and it can be taken back.
    const put = words(<AttachmentTray items={[ready({ put: "docs/plan.pdf" })]} sees onRemove={noop} onChange={noop} />);
    expect(put).toContain("Will be put in the project at docs/plan.pdf when you send. Don't put it there");
    // On an agent's page a file can't be put in the project.
    expect(words(<AttachmentTray items={[ready()]} sees canPut={false} onRemove={noop} onChange={noop} />)).not.toContain("Put this in the project");
    expect(words(<AttachmentTray items={[ready({ state: "failed", file: undefined, error: "Files of that type can't be attached." })]} sees onRemove={noop} onChange={noop} />)).toContain("Files of that type can't be attached.");
    expect(draw(<AttachmentTray items={[]} sees onRemove={noop} onChange={noop} />)).toBe("");
  });

  it("shows a sent message's files as chips under it, with where one was put", () => {
    const text = words(<SentAttachments items={[{ id: "a1", name: "plan.pdf", kind: "document", pages: 4, put: "docs/plan.pdf" }, { id: "a2", name: "shot.png", kind: "image", unseen: true }]} />);
    expect(text).toContain("plan.pdf read as text, 4 pages · put in the project at docs/plan.pdf");
    expect(text).toContain("shot.png a picture the AI cannot see; described by you");
    expect(draw(<SentAttachments items={[]} />)).toBe("");
  });
});

describe("the conversation: notes, files and rewind", () => {
  it("draws a prompt's files and a rewind control on each message the owner sent", () => {
    const steps = [
      step(1, "checkpoint", { id: "cp", label: "before" }),
      step(2, "put", { att: "a1", name: "plan.md", path: "docs/plan.md", src: "prompt" }, "r1"),
      step(3, "put_done", { att: "a1", name: "plan.md", path: "docs/plan.md", src: "prompt", ok: true }, "r1"),
      step(4, "steer", { id: "s1", text: "Also make it blue", attachments: [{ id: "a3", name: "blue.txt", kind: "document" }] }),
      step(5, "steer_read", { ids: ["s1"] }),
      step(6, "put_done", { att: "a3", name: "blue.txt", path: "x/blue.txt", src: "s1", ok: false, error: "That file is locked." }, "r2"),
    ];
    const html = draw(turnView({ turn: { ...TURN, attachments: [{ id: "a1", name: "plan.md", kind: "document", put: "docs/plan.md" }] }, steps, onRewind: noop }));
    const text = words(turnView({ turn: { ...TURN, attachments: [{ id: "a1", name: "plan.md", kind: "document", put: "docs/plan.md" }] }, steps, onRewind: noop, openSteps: true }));
    expect(text).toContain("plan.md read as text · put in the project at docs/plan.md");
    expect(text).toContain("Put plan.md in the project at docs/plan.md.");
    expect(text).toContain("blue.txt couldn't be put in the project at x/blue.txt: That file is locked.");
    expect(text).toContain("Also make it blue");
    // The prompt's control says what it does; a message sent while it worked says it goes to the start of the request.
    expect(html.split('data-testid="rewind-message"').length - 1).toBe(2);
    expect(html).toContain(`aria-label="${rewindLabel(false)}"`);
    expect(html).toContain(`aria-label="${rewindLabel(true)}"`);
    expect(rewindLabel(true)).toContain("start of this request");
    // No control without a saved point to go back to, on a request already taken back, or when rewinding isn't offered.
    expect(draw(turnView({ turn: { ...TURN, has_checkpoint: false }, steps, onRewind: noop }))).not.toContain("rewind-message");
    expect(draw(turnView({ turn: { ...TURN, rewound: true }, steps, onRewind: noop }))).not.toContain("rewind-message");
    expect(draw(turnView({ steps }))).not.toContain("rewind-message");
    // Work that is still going can be rewound from too (it is stopped first), even before its folder was saved.
    expect(draw(turnView({ turn: { ...TURN, status: "running", has_checkpoint: false }, steps: [], onRewind: noop }))).toContain("rewind-message");
  });

  it("says who a message on an agent's page is from, and tells the orchestrator's side that the owner wrote to a job", () => {
    const rows = activity(
      [
        step(1, "steer", { id: "n1", text: "Use capitals.", from: "orchestrator_note" }),
        step(2, "steer_read", { ids: ["n1"] }),
        step(3, "steer", { id: "n2", text: "Tabs, please.", from: "owner" }),
      ],
      { status: "running" }
    );
    expect(rows.map((r) => [r.kind, r.from, r.detail])).toEqual([
      ["message", "orchestrator_note", "A note from the orchestrator · read by the agent"],
      ["message", "owner", "From you, to this agent · the agent reads this before its next step"],
    ]);
    // A head's note to one of its own team is under the head's name, not the orchestrator's.
    const fromHead = activity([step(1, "steer", { id: "h1", text: "Use tabs.", from: "orchestrator_note", from_name: "Builder 1" }), step(2, "steer", { id: "h2", text: "New brief.", from: "orchestrator", from_name: "Builder 1" })], { status: "running" });
    expect(fromHead.map((r) => r.detail)).toEqual(["A note from Builder 1 · the agent reads this before its next step", "New instructions from Builder 1 · the agent reads this before its next step"]);
    const told = activity([step(1, "steer", { id: "i1", text: "The owner told job 3 ('Fix it'): \"Tabs\"", from: "owner_to_job", job: 3 })], { status: "running" });
    expect(told.map((r) => [r.kind, r.text])).toEqual([["note", "You wrote to job 3's agent directly. The orchestrator was told, so it doesn't work against it."]]);
    // A note passed on by the orchestrator is one line in its own log.
    const passed = activity([step(1, "tool", { call_id: "c", name: "tell_job", args: { job: 2, text: "x" } }, "r"), step(2, "result", { call_id: "c", name: "tell_job", ok: true, data: {} }, "r")], { status: "done" });
    expect(passed[0].text).toBe("Passed a note to job 2");
  });

  it("asks before a rewind: what it does, that work is stopped first, and what it cannot put back", () => {
    const target: RewindTarget = { turnId: "t1", text: "Build the page", attachments: [{ id: "a1", name: "plan.md", kind: "document" }], steer: false, request: "Build the page" };
    const calm = words(<RewindQuestion target={target} working={false} limits={["Anything that was pushed."]} busy={false} onConfirm={noop} onClose={noop} />);
    expect(rewindTitle(false)).toBe("Rewind to before this message?");
    expect(calm).toContain("go back to how they were just before this message");
    expect(calm).toContain("Your message is put back in the message box, with what you attached to it, so you can change it and send it again.");
    expect(calm).toContain("you can undo the rewind until you send something new");
    expect(calm).toContain("What a rewind can't put back Anything that was pushed.");
    expect(calm).toContain("Rewind to here");
    expect(calm).not.toContain("stopped first");
    const busy = words(<RewindQuestion target={target} working limits={[]} busy={false} onConfirm={noop} onClose={noop} />);
    expect(busy).toContain("It will be stopped first, and the rewind happens once it has stopped. Decisions it is waiting on are dropped.");
    expect(busy).toContain("Stop the work and rewind");
    // Until the server's list is here, the same four lines are said from the page's own copy.
    for (const line of REWIND_LIMITS) expect(busy).toContain(line);
    // From a message sent while it worked: it goes to the start of that request, and says which.
    const steer = words(<RewindQuestion target={{ ...target, text: "Also blue", steer: true, attachments: [] }} working={false} limits={[]} busy={false} onConfirm={noop} onClose={noop} />);
    expect(rewindTitle(true)).toBe("Rewind to the start of this request?");
    expect(steer).toContain("the folder goes back to how it was just before that request began (“Build the page”)");
    expect(words(<UndoRewindBar busy={false} onUndo={noop} />)).toBe("The folder was rewound. The greyed-out messages are kept until you send something new. Undo the rewind");
  });
});

describe("writing to one agent", () => {
  const box = (over: Partial<Parameters<typeof AgentMessageBox>[0]> = {}) => (
    <AgentMessageBox over={false} jobNumber={3} text="" busy={false} error={null} onText={noop} onSend={noop} onTellOrchestrator={noop} {...over} />
  );

  it("offers a box while its job is going, saying when it is read and that the orchestrator is told", () => {
    const text = words(box());
    expect(text).toContain("Write to this agent (job 3). It reads your message before its next step and keeps its work so far. The orchestrator is told what you said.");
    expect(text).toContain("Send to this agent");
    expect(draw(box())).toContain("disabled");
    expect(words(box({ text: "hi", blockedWhy: "A file is still being sent to Promptly." }))).toContain("A file is still being sent to Promptly.");
  });

  it("once the job is over, says so and offers the orchestrator instead", () => {
    const text = words(box({ over: true }));
    expect(text).toBe("This job is over, so its agent can't be told anything more. The orchestrator can start new work for what is still to do. Tell the orchestrator instead");
    expect(draw(box({ over: true }))).not.toContain("textarea");
  });
});
