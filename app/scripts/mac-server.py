#!/usr/bin/env python3
"""A stand-in for a Promptly server, for `mac-use.sh`: one page that says what happens to it.

mac-server.py <port> <folder>: what the page says goes, line by line, to `said` in the folder; what
it is to do next is put in `todo` there, one word.
"""

import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import unquote

folder = Path(sys.argv[2])
said, todo = folder / "said", folder / "todo"

PAGE = """<!doctype html><meta charset="utf-8"><title>Stand-in</title>
<body style="margin:0;font:16px -apple-system;background:#faf8f5;color:#333">
<p style="margin:24px">A stand-in for Promptly. <input id="box" autofocus></p><pre id="all" style="margin:24px"></pre>
<script>
const say = (what) => { all.textContent += what + "\\n"; fetch("/said/" + encodeURIComponent(what)); };
const app = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args).then((a) => say(name + " " + JSON.stringify(a)), (e) => say(name + " failed: " + e));
say("loaded; was here before: " + (localStorage.getItem("here") === "1" && document.cookie.includes("here=1")));
localStorage.setItem("here", "1");
document.cookie = "here=1; max-age=86400";
say("width " + innerWidth);
addEventListener("resize", () => say("width " + innerWidth));
addEventListener("keydown", (e) => e.metaKey && e.key !== "Meta" && say("key " + e.key));
addEventListener("paste", (e) => say("pasted " + e.clipboardData.getData("text")));
const does = {
  download: () => { const a = document.createElement("a"); a.href = "/file"; a.download = "mac-use.txt"; a.click(); },
  blob: () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["made in the page"])); a.download = "mac-use-made.txt"; a.click(); },
  print: () => window.print(),
  // As `printPdf.ts` in the web app: a page of its own, made in a frame that is not seen.
  paper: () => {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0";
    document.body.appendChild(frame);
    const win = frame.contentWindow, d = win.document;
    d.open(); d.write("<!DOCTYPE html><html><head><style>@page { margin: 0 } p { color: #b00; font-size: 60px; break-after: page }</style></head><body><p>Paper one</p><p>Paper two</p></body></html>"); d.close();
    win.print();
  },
  where: () => navigator.geolocation.getCurrentPosition(() => say("where yes"), (e) => say("where " + e.code + " " + e.message), { timeout: 4000 }),
  badge: () => app("desktop_badge", { count: 3 }),
  info: () => app("desktop_info"),
  notify: () => app("desktop_notify", { title: "A stand-in", body: "For a look at how it comes up." }),
  select: () => { box.value = "copied here"; box.focus(); box.select(); },
  microphone: () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => say("microphone yes"), (e) => say("microphone " + e.name)),
};
setInterval(async () => { const next = await (await fetch("/todo")).text().catch(() => ""); if (next) does[next](); }, 300);
</script>"""


class Answers(BaseHTTPRequestHandler):
    def give(self, text, kind="text/plain", **more):
        body = text.encode()
        self.send_response(200)
        self.send_header("Content-Type", f"{kind}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in more.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/health":
            self.give('{"status":"ok","service":"promptly-backend"}', "application/json")
        elif self.path.startswith("/said/"):
            with said.open("a") as f:
                f.write(unquote(self.path[6:]) + "\n")
            self.give("")
        elif self.path == "/todo":
            next_one = todo.read_text().strip() if todo.exists() else ""
            todo.unlink(missing_ok=True)
            self.give(next_one)
        elif self.path == "/file":
            self.give("from the server", Content_Disposition='attachment; filename="mac-use.txt"')
        elif self.path == "/favicon.ico":
            self.send_error(404)
        else:
            self.give(PAGE, "text/html")

    def log_message(self, *_):
        pass


class Server(ThreadingHTTPServer):
    def server_bind(self):
        # Without asking the network for this computer's name, for which a Mac asks the person.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


Server(("127.0.0.1", int(sys.argv[1])), Answers).serve_forever()
