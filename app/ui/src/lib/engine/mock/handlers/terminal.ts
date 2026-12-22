import type { MethodName, Terminal } from "@/protocol";
import { newId } from "../ids";
import type { TerminalRecord } from "../state";
import { fail, workspaceOf, type HandlerContext, type HandlerGroup } from "./common";

type TerminalMethods = Extract<MethodName, `terminal.${string}`>;

/** Scrollback kept per terminal, like the engine: the last 256 KB. */
const MAX_SCROLLBACK = 256 * 1024;

export function terminalHandlers(ctx: HandlerContext): HandlerGroup<TerminalMethods> {
  const get = (id: string): TerminalRecord => ctx.state.terminals.get(id) ?? fail("not_found", "That terminal has been closed.");

  const out = (rec: TerminalRecord, data: string) => {
    rec.scrollback = (rec.scrollback + data).slice(-MAX_SCROLLBACK);
    ctx.emit("terminal.output", { terminal_id: rec.terminal.id, data });
  };

  const prompt = (rec: TerminalRecord) => {
    const home = ctx.state.homeDir;
    const cwd = rec.terminal.cwd.startsWith(home) ? "~" + rec.terminal.cwd.slice(home.length) : rec.terminal.cwd;
    out(rec, `\x1b[32msam@mock\x1b[0m:\x1b[34m${cwd}\x1b[0m$ `);
  };

  const exit = (rec: TerminalRecord, code: number) => {
    rec.terminal.exit_code = code;
    ctx.emit("terminal.exited", { terminal_id: rec.terminal.id, exit_code: code });
  };

  /** A tiny pretend shell. */
  const run = (rec: TerminalRecord, line: string) => {
    const [cmd = "", ...args] = line.trim().split(/\s+/);
    switch (cmd) {
      case "":
        break;
      case "ls":
        out(rec, rec.workspace.list("").filter((e) => !e.ignored).map((e) => (e.is_dir ? `\x1b[34m${e.name}/\x1b[0m` : e.name)).join("  ") + "\r\n");
        break;
      case "pwd":
        out(rec, rec.terminal.cwd + "\r\n");
        break;
      case "echo":
        out(rec, args.join(" ") + "\r\n");
        break;
      case "clear":
        out(rec, "\x1b[2J\x1b[H");
        break;
      case "help":
        out(rec, "This is the mock engine's pretend shell: ls, pwd, echo, clear, exit.\r\n");
        break;
      case "exit":
        exit(rec, 0);
        return;
      default:
        out(rec, `${cmd}: command not found (the mock shell knows ls, pwd, echo, clear and exit)\r\n`);
    }
    prompt(rec);
  };

  return {
    "terminal.open": (p) => {
      const ws = workspaceOf(ctx, p.workspace);
      const terminal: Terminal = {
        id: newId("term"),
        workspace: p.workspace,
        title: p.title?.trim() || (p.command ? p.command : "Terminal"),
        cwd: ws.root,
        cols: p.cols,
        rows: p.rows,
        exit_code: null,
      };
      const rec: TerminalRecord = { terminal, scrollback: "", line: "", workspace: ws };
      ctx.state.terminals.set(terminal.id, rec);
      queueMicrotask(() => {
        prompt(rec);
        if (p.command) {
          out(rec, p.command + "\r\n");
          run(rec, p.command);
        }
      });
      return terminal;
    },
    "terminal.list": (p) => {
      const key = p.workspace ? JSON.stringify(p.workspace) : null;
      return {
        terminals: [...ctx.state.terminals.values()].map((r) => r.terminal).filter((t) => key === null || JSON.stringify(t.workspace) === key),
      };
    },
    "terminal.attach": (p) => {
      const rec = get(p.terminal_id);
      return { terminal: rec.terminal, scrollback: rec.scrollback };
    },
    "terminal.write": (p) => {
      const rec = get(p.terminal_id);
      if (rec.terminal.exit_code != null) fail("conflict", "That terminal has exited. Open a new one.");
      for (const ch of p.data) {
        if (ch === "\r" || ch === "\n") {
          out(rec, "\r\n");
          const line = rec.line;
          rec.line = "";
          run(rec, line);
          if (rec.terminal.exit_code != null) break;
        } else if (ch === "\x7f" || ch === "\b") {
          if (rec.line) {
            rec.line = rec.line.slice(0, -1);
            out(rec, "\b \b");
          }
        } else if (ch === "\x03") {
          rec.line = "";
          out(rec, "^C\r\n");
          prompt(rec);
        } else if (ch >= " ") {
          rec.line += ch;
          out(rec, ch);
        }
      }
      return {};
    },
    "terminal.resize": (p) => {
      const rec = get(p.terminal_id);
      rec.terminal.cols = p.cols;
      rec.terminal.rows = p.rows;
      return {};
    },
    "terminal.close": (p) => {
      const rec = get(p.terminal_id);
      ctx.state.terminals.delete(p.terminal_id);
      if (rec.terminal.exit_code == null) exit(rec, 0);
      return {};
    },
  };
}
