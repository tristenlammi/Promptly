"""A pretend mail server: IMAP and SMTP in memory, for tests and for looking at Mail.

``MAIL_TEST_HOST`` can point the live mail tests at a real throwaway server
(GreenMail, which is what ``scripts/check`` does). Without one they run against
this, inside the test process, so they never quietly skip. It speaks the parts of
IMAP and SMTP that ``app/mail`` uses, on GreenMail's ports, with GreenMail's two
people (alice and bob) and its ``/api/service/reset``.

It can also misbehave, which a real one won't do on request: drop every line
(``/api/pretend/drop``), take a message and hang up without saying so
(``/api/pretend/smtp?mode=vanish``), turn everything away (``mode=refuse``), or
change a password (``/api/pretend/password?user=&to=``).

By hand, for a stack to connect to: ``python tests/pretend_mail.py 0.0.0.0``.
"""
from __future__ import annotations

import base64
import http.server
import os
import re
import socket
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from dataclasses import dataclass, field
from email import message_from_bytes
from email.utils import getaddresses

SMTP, IMAP, SMTPS, IMAPS, API = 3025, 3143, 3465, 3993, 8080
PASSWORD = "testpass"
FIRST_PEOPLE = ("alice@mailtest.example", "bob@mailtest.example")
CAPABILITIES = "IMAP4rev1 IDLE MOVE UIDPLUS LITERAL+"


@dataclass
class Letter:
    uid: int
    raw: bytes
    flags: set[str] = field(default_factory=set)


@dataclass
class Folder:
    validity: int
    next_uid: int = 1
    mail: list[Letter] = field(default_factory=list)

    def add(self, raw: bytes, flags: set[str] | None = None) -> int:
        uid = self.next_uid
        self.next_uid += 1
        self.mail.append(Letter(uid, raw, set(flags or ())))
        return uid


class World:
    """Everyone's mailboxes, and how the server is behaving."""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.lines: set[socket.socket] = set()
        self.special: dict[str, str] = {}
        self._validity = int(time.time())
        self.reset()

    def reset(self) -> None:
        with self.lock:
            self.smtp_mode = "ok"
            self.taken: list[dict] = []
            self.passwords = {p: PASSWORD for p in FIRST_PEOPLE}
            self.boxes: dict[str, dict[str, Folder]] = {}
            self.special = {}

    def folder(self) -> Folder:
        self._validity += 1
        return Folder(self._validity)

    def box(self, user: str) -> dict[str, Folder]:
        with self.lock:
            return self.boxes.setdefault(user, {"INBOX": self.folder()})

    def drop(self) -> int:
        with self.lock:
            lines, self.lines = list(self.lines), set()
        for line in lines:
            try:
                line.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        return len(lines)


def _tokens(text: bytes) -> list:
    """An IMAP argument list: atoms, quoted strings, lists. Literals were read before
    this, as quoted strings."""
    out: list = []
    stack = [out]
    i = 0
    while i < len(text):
        c = text[i : i + 1]
        if c in b" ":
            i += 1
        elif c == b"(":
            fresh: list = []
            stack[-1].append(fresh)
            stack.append(fresh)
            i += 1
        elif c == b")":
            stack.pop()
            i += 1
        elif c == b'"':
            j, word = i + 1, b""
            while text[j : j + 1] != b'"':
                if text[j : j + 1] == b"\\":
                    j += 1
                word += text[j : j + 1]
                j += 1
            stack[-1].append(word)
            i = j + 1
        else:
            j, depth = i, 0
            while j < len(text) and (depth or text[j : j + 1] not in (b" ", b")", b"(")):
                depth += {b"[": 1, b"]": -1}.get(text[j : j + 1], 0)
                j += 1
            stack[-1].append(text[i:j])
            i = j
    return out


def _uids(said: bytes, folder: Folder, by_uid: bool = True) -> list[Letter]:
    highest = max((m.uid for m in folder.mail), default=0) if by_uid else len(folder.mail)
    wanted: list[Letter] = []
    for part in said.decode().split(","):
        low, _, high = part.partition(":")
        a = highest if low == "*" else int(low)
        b = a if not high else highest if high == "*" else int(high)
        a, b = min(a, b), max(a, b)
        for n, m in enumerate(folder.mail, 1):
            if a <= (m.uid if by_uid else n) <= b and m not in wanted:
                wanted.append(m)
    return wanted


def _head(raw: bytes) -> bytes:
    end = raw.find(b"\r\n\r\n")
    return raw if end < 0 else raw[: end + 4]


def _envelope(raw: bytes) -> bytes:
    said = message_from_bytes(_head(raw))

    def text(name: str) -> bytes:
        value = said.get(name)
        return b"NIL" if value is None else b'"' + str(value).replace("\\", "\\\\").replace('"', '\\"').encode() + b'"'

    def people(name: str) -> bytes:
        found = [(n, a) for n, a in getaddresses(said.get_all(name, [])) if "@" in a]
        rows = [b'("%s" NIL "%s" "%s")' % (n.encode(), *(p.encode() for p in a.rsplit("@", 1))) for n, a in found]
        return b"(" + b"".join(rows) + b")" if rows else b"NIL"

    return b"(" + b" ".join([text("Date"), text("Subject"), *(people(n) for n in ("From", "From", "Reply-To", "To", "Cc", "Bcc")), text("In-Reply-To"), text("Message-ID")]) + b")"


class Line(socketserver.StreamRequestHandler):
    """One connection, plain or TLS."""

    world: World
    context: ssl.SSLContext | None = None

    def setup(self) -> None:
        if self.context is not None:
            self.request = self.context.wrap_socket(self.request, server_side=True)
        self.request.settimeout(600)
        with self.world.lock:
            self.world.lines.add(self.request)
        super().setup()

    def finish(self) -> None:
        with self.world.lock:
            self.world.lines.discard(self.request)
        try:
            super().finish()
        except (OSError, ValueError):
            pass

    def say(self, text: str | bytes) -> None:
        self.wfile.write((text.encode() if isinstance(text, str) else text) + b"\r\n")
        self.wfile.flush()

    def handle(self) -> None:
        try:
            self.talk()
        except (OSError, ssl.SSLError, ValueError):
            pass


class ImapLine(Line):
    user = ""
    at: Folder | None = None
    told = 0

    def talk(self) -> None:
        self.say(f"* OK [CAPABILITY {CAPABILITIES}] pretend mail ready")
        while True:
            line = self._command()
            if line is None:
                return
            tag, _, rest = line.partition(b" ")
            verb, _, args = rest.partition(b" ")
            verb = verb.upper()
            by_uid = verb == b"UID"
            if by_uid:
                verb, _, args = args.partition(b" ")
                verb = verb.upper()
            do = getattr(self, f"do_{verb.decode().lower()}", None)
            name = tag.decode()
            if do is None or (not self.user and verb not in (b"LOGIN", b"CAPABILITY", b"LOGOUT", b"NOOP")):
                self.say(f"{name} BAD don't know that")
                continue
            try:
                with self.world.lock if verb not in (b"IDLE",) else threading.Lock():
                    answer = do(_tokens(args), by_uid)
            except LookupError as e:
                self.say(f"{name} NO {e.args[0] if e.args else 'no'}")
                continue
            self.say(f"{name} OK {answer or 'done'}")
            if verb == b"LOGOUT":
                return

    def _command(self) -> bytes | None:
        """A whole command, with any literals put back in as quoted strings."""
        whole = b""
        while True:
            line = self.rfile.readline()
            if not line:
                return None
            line = line.rstrip(b"\r\n")
            literal = re.search(rb"\{(\d+)(\+?)\}$", line)
            if not literal:
                return whole + line
            whole += line[: literal.start()]
            if not literal.group(2):
                self.say("+ go on")
            body = self.rfile.read(int(literal.group(1)))
            whole += b'"' + body.replace(b"\\", b"\\\\").replace(b'"', b'\\"') + b'"'

    def _named(self, name: bytes) -> Folder:
        box = self.world.box(self.user)
        key = name.decode()
        key = "INBOX" if key.upper() == "INBOX" else key
        if key not in box:
            raise LookupError("[TRYCREATE] no such folder")
        return box[key]

    def do_capability(self, args: list, by_uid: bool) -> str:
        self.say(f"* CAPABILITY {CAPABILITIES}")
        return ""

    def do_login(self, args: list, by_uid: bool) -> str:
        user, password = args[0].decode(), args[1].decode()
        if self.world.passwords.get(user) != password:
            raise LookupError("[AUTHENTICATIONFAILED] wrong password")
        self.user = user
        return ""

    def do_logout(self, args: list, by_uid: bool) -> str:
        self.say("* BYE")
        return ""

    def _news(self) -> None:
        if self.at is not None and len(self.at.mail) != self.told:
            self.told = len(self.at.mail)
            self.say(f"* {self.told} EXISTS")

    def do_noop(self, args: list, by_uid: bool) -> str:
        self._news()
        return ""

    def do_list(self, args: list, by_uid: bool) -> str:
        pattern = (args[-1].decode() if args else "*") or "*"
        fits = re.compile("".join(".*" if c == "*" else "[^/]*" if c == "%" else re.escape(c) for c in pattern), re.IGNORECASE)
        for name in [n for n in self.world.box(self.user) if fits.fullmatch(n)]:
            mark = self.world.special.get(name, "")
            self.say(f'* LIST ({mark}) "/" "{name}"')
        return ""

    do_lsub = do_list

    def do_select(self, args: list, by_uid: bool) -> str:
        folder = self._named(args[0])
        self.at, self.told = folder, len(folder.mail)
        self.say("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)")
        self.say(f"* {len(folder.mail)} EXISTS")
        self.say("* 0 RECENT")
        self.say(f"* OK [UIDVALIDITY {folder.validity}] ok")
        self.say(f"* OK [UIDNEXT {folder.next_uid}] ok")
        return "[READ-WRITE]"

    do_examine = do_select

    def do_create(self, args: list, by_uid: bool) -> str:
        self.world.box(self.user).setdefault(args[0].decode(), self.world.folder())
        return ""

    def do_delete(self, args: list, by_uid: bool) -> str:
        self._named(args[0])
        del self.world.box(self.user)[args[0].decode()]
        return ""

    def do_append(self, args: list, by_uid: bool) -> str:
        folder = self._named(args[0])
        flags = next((a for a in args[1:-1] if isinstance(a, list)), [])
        uid = folder.add(args[-1], {f.decode() for f in flags})
        return f"[APPENDUID {folder.validity} {uid}]"

    def do_search(self, args: list, by_uid: bool) -> str:
        found = list(self.at.mail)
        i = 0
        while i < len(args):
            word = args[i].upper()
            if word == b"CHARSET":
                i += 2
            elif word == b"UID":
                found = [m for m in found if m in _uids(args[i + 1], self.at)]
                i += 2
            elif word == b"HEADER":
                name, value = args[i + 1].decode(), args[i + 2].decode().lower()
                found = [m for m in found if value in str(message_from_bytes(_head(m.raw)).get(name, "")).lower()]
                i += 3
            elif word in (b"SEEN", b"UNSEEN", b"FLAGGED", b"UNFLAGGED", b"DELETED", b"UNDELETED", b"DRAFT"):
                has = not word.startswith(b"UN")
                mark = "\\" + (word if has else word[2:]).decode().capitalize()
                found = [m for m in found if (mark in m.flags) == has]
                i += 1
            elif word == b"SUBJECT":
                said = args[i + 1].decode().lower()
                found = [m for m in found if said in str(message_from_bytes(_head(m.raw)).get("Subject", "")).lower()]
                i += 2
            elif word == b"ALL":
                i += 1
            else:
                raise LookupError("can't search for that")
        self.say(" ".join(["* SEARCH", *(str(m.uid) for m in found)]))
        return ""

    def do_fetch(self, args: list, by_uid: bool) -> str:
        items = args[1] if isinstance(args[1], list) else [args[1]]
        wanted = b" ".join(x if isinstance(x, bytes) else b"" for x in items).upper()
        for m in _uids(args[0], self.at, by_uid):
            out = [f"UID {m.uid}".encode()]
            if b"FLAGS" in wanted:
                out.append(f"FLAGS ({' '.join(sorted(m.flags))})".encode())
            if b"RFC822.SIZE" in wanted:
                out.append(f"RFC822.SIZE {len(m.raw)}".encode())
            if b"ENVELOPE" in wanted:
                out.append(b"ENVELOPE " + _envelope(m.raw))
            if b"BODY.PEEK[HEADER.FIELDS" in wanted:
                found = re.search(rb"(?im)^message-id:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*", _head(m.raw))
                text = (found.group(0) + b"\r\n\r\n") if found else b"\r\n"
                out.append(b"BODY[HEADER.FIELDS (MESSAGE-ID)] {%d}\r\n%s" % (len(text), text))
            elif b"BODY.PEEK[HEADER]" in wanted:
                text = _head(m.raw)
                out.append(b"BODY[HEADER] {%d}\r\n%s" % (len(text), text))
            elif b"BODY.PEEK[]" in wanted:
                out.append(b"BODY[] {%d}\r\n%s" % (len(m.raw), m.raw))
            self.say(b"* %d FETCH (%s)" % (self.at.mail.index(m) + 1, b" ".join(out)))
        return ""

    def do_store(self, args: list, by_uid: bool) -> str:
        how = args[1].decode().upper()
        flags = {f.decode() for f in (args[2] if isinstance(args[2], list) else args[2:])}
        for m in _uids(args[0], self.at, by_uid):
            m.flags = m.flags | flags if how.startswith("+") else m.flags - flags if how.startswith("-") else flags
            if "SILENT" not in how:
                self.say(f"* {self.at.mail.index(m) + 1} FETCH (UID {m.uid} FLAGS ({' '.join(sorted(m.flags))}))")
        return ""

    def _remove(self, letters: list[Letter]) -> None:
        for m in letters:
            n = self.at.mail.index(m) + 1
            self.at.mail.remove(m)
            self.told = len(self.at.mail)
            self.say(f"* {n} EXPUNGE")

    def do_copy(self, args: list, by_uid: bool) -> str:
        to = self._named(args[1])
        for m in _uids(args[0], self.at, by_uid):
            to.add(m.raw, m.flags)
        return ""

    def do_move(self, args: list, by_uid: bool) -> str:
        letters = _uids(args[0], self.at, by_uid)
        self.do_copy(args, by_uid)
        self._remove(letters)
        return ""

    def do_expunge(self, args: list, by_uid: bool) -> str:
        among = _uids(args[0], self.at) if args else list(self.at.mail)
        self._remove([m for m in among if "\\Deleted" in m.flags])
        return ""

    def do_close(self, args: list, by_uid: bool) -> str:
        self.at = None
        return ""

    def do_idle(self, args: list, by_uid: bool) -> str:
        self.say("+ idling")
        over = threading.Event()

        def until_done() -> None:
            try:
                self.rfile.readline()
            finally:
                over.set()

        threading.Thread(target=until_done, daemon=True).start()
        while not over.wait(0.1):
            self._news()
        return ""


class SmtpLine(Line):
    def talk(self) -> None:
        w = self.world
        self.say("220 pretend mail")
        user, sender, to = "", "", []
        while True:
            line = self.rfile.readline()
            if not line:
                return
            text = line.decode("utf-8", "replace").strip()
            verb = text[:4].upper()
            if verb in ("EHLO", "HELO"):
                self.say("250-pretend\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 AUTH PLAIN LOGIN")
            elif verb == "AUTH":
                user = self._auth(text)
                self.say("235 welcome" if user else "535 wrong password")
            elif verb == "MAIL":
                sender, to = text, []
                self.say("250 ok")
            elif verb == "RCPT":
                addr = re.search(r"<([^>]*)>", text)
                if w.smtp_mode == "refuse" or not addr or addr.group(1).startswith("nobody@"):
                    self.say("550 no such person")
                else:
                    to.append(addr.group(1))
                    self.say("250 ok")
            elif verb == "DATA":
                self.say("354 go on")
                raw = b""
                while True:
                    part = self.rfile.readline()
                    if not part:
                        return
                    if part.rstrip(b"\r\n") == b".":
                        break
                    raw += part[1:] if part.startswith(b"..") else part
                with w.lock:
                    w.taken.append({"to": list(to), "from": sender, "raw": raw})
                    for addr in to:
                        if addr in w.passwords:
                            w.box(addr)["INBOX"].add(raw)
                if w.smtp_mode == "vanish":
                    return
                self.say("250 taken")
            elif verb == "QUIT":
                self.say("221 bye")
                return
            else:
                self.say("250 ok")

    def _auth(self, text: str) -> str:
        parts = text.split()
        if parts[1].upper() == "PLAIN":
            if len(parts) < 3:
                self.say("334 ")
                parts.append(self.rfile.readline().decode().strip())
            _, user, password = base64.b64decode(parts[2]).decode().split("\0")
        else:
            if len(parts) < 3:
                self.say("334 VXNlcm5hbWU6")
                parts.append(self.rfile.readline().decode().strip())
            user = base64.b64decode(parts[2]).decode()
            self.say("334 UGFzc3dvcmQ6")
            password = base64.b64decode(self.rfile.readline().strip()).decode()
        return user if self.world.passwords.get(user) == password else ""


class Control(http.server.BaseHTTPRequestHandler):
    world: World

    def _go(self) -> None:
        where = urllib.parse.urlparse(self.path)
        said = {k: v[0] for k, v in urllib.parse.parse_qs(where.query).items()}
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length) if length else b""
        w = self.world
        if where.path == "/api/service/reset":
            w.drop()
            w.reset()
        elif where.path == "/api/pretend/drop":
            w.drop()
        elif where.path == "/api/pretend/smtp":
            w.smtp_mode = said.get("mode", "ok")
        elif where.path == "/api/pretend/password":
            w.passwords[said["user"]] = said["to"]
        elif where.path == "/api/pretend/special":
            w.special[said["folder"]] = said["mark"]
        elif where.path == "/api/pretend/put":
            # Straight into a folder, with its flags: how a mailbox gets its history.
            with w.lock:
                folder = w.box(said["user"]).setdefault(said.get("folder", "INBOX"), w.folder())
                folder.add(body, {f"\\{f}" for f in said.get("flags", "").split(",") if f})
        elif where.path != "/api/service/readiness":
            self.send_error(404)
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    do_GET = do_POST = _go

    def log_message(self, *args) -> None:
        pass


class _Threads(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address) -> None:
        pass  # A client that didn't trust our certificate, or a line we dropped.


def certificate(host: str, folder: str) -> tuple[str, str]:
    key, cert = os.path.join(folder, "key.pem"), os.path.join(folder, "cert.pem")
    name = f"IP:{host}" if re.fullmatch(r"[\d.]+", host) else f"DNS:{host}"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3", "-subj", f"/CN={host}", "-addext", f"subjectAltName={name}", "-keyout", key, "-out", cert],
        check=True, capture_output=True,
    )
    return key, cert


def serve(host: str, folder: str, listen: str | None = None) -> tuple[World, str]:
    """Starts it. Returns its mailboxes and the certificate to trust."""
    world = World()
    key, cert = certificate(host, folder)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    for port, kind, tls in ((SMTP, SmtpLine, None), (SMTPS, SmtpLine, context), (IMAP, ImapLine, None), (IMAPS, ImapLine, context)):
        handler = type("On", (kind,), {"world": world, "context": tls})
        threading.Thread(target=_Threads((listen or host, port), handler).serve_forever, daemon=True).start()
    control = type("Ctl", (Control,), {"world": world})
    web = http.server.ThreadingHTTPServer((listen or host, API), control)
    web.daemon_threads = True
    threading.Thread(target=web.serve_forever, daemon=True).start()
    return world, cert


_running = ""


def host_for_tests() -> str:
    """The mail server the live tests use: ``MAIL_TEST_HOST``, or this one, started once
    per test process on an address of its own (so parallel runs don't meet)."""
    global _running
    if os.environ.get("MAIL_TEST_HOST"):
        return os.environ["MAIL_TEST_HOST"]
    if not _running:
        worker = "".join(c for c in os.environ.get("PYTEST_XDIST_WORKER", "") if c.isdigit())
        host = f"127.0.0.{20 + int(worker or 0)}"
        try:
            _, cert = serve(host, tempfile.mkdtemp(prefix="pretend-mail-"))
        except (OSError, subprocess.CalledProcessError):
            return ""  # No openssl, or no loopback to spare: those tests skip and say so.
        os.environ["SSL_CERT_FILE"] = cert
        _running = host
    return _running


if __name__ == "__main__":
    listen = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"
    name = sys.argv[2] if len(sys.argv) > 2 else "host.docker.internal"
    _, made = serve(name, tempfile.mkdtemp(prefix="pretend-mail-"), listen=listen)
    print(f"pretend mail for {name}: imap {IMAPS}, smtp {SMTPS}, control {API}", flush=True)
    threading.Event().wait()
