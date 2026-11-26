"""The few parts of the WebSocket protocol (RFC 6455) a preview needs.

A previewed app's live reload talks WebSocket. The browser's socket ends at
this server (Starlette speaks that side). The app's end is inside the sandbox
on the owner's computer, reached as raw bytes through the runner, so this
server speaks the *client* side of the protocol to it by hand: the opening
handshake, and frames in both directions. No extensions are ever offered, so
none have to be understood. Pure functions and one small parser: no I/O here.
"""
from __future__ import annotations

import base64
import hashlib
import os
import struct

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
# The largest message taken from an app in one go.
MAX_MESSAGE = 8 * 1024 * 1024

TEXT, BINARY, CLOSE, PING, PONG = 0x1, 0x2, 0x8, 0x9, 0xA


def new_key() -> str:
    return base64.b64encode(os.urandom(16)).decode()


def accept_for(key: str) -> str:
    return base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()


def frame(opcode: int, payload: bytes, *, mask: bytes | None = None) -> bytes:
    """One whole frame from a client: always masked, as the protocol demands."""
    key = mask if mask is not None else os.urandom(4)
    n = len(payload)
    head = bytes([0x80 | opcode])
    if n < 126:
        head += bytes([0x80 | n])
    elif n < 65536:
        head += bytes([0x80 | 126]) + struct.pack(">H", n)
    else:
        head += bytes([0x80 | 127]) + struct.pack(">Q", n)
    # XOR with the 4-byte key, done on whole integers so a large payload is quick.
    if n:
        stretched = (key * (n // 4 + 1))[:n]
        masked = (int.from_bytes(payload, "big") ^ int.from_bytes(stretched, "big")).to_bytes(n, "big")
    else:
        masked = b""
    return head + key + masked


def close_frame(code: int = 1000) -> bytes:
    return frame(CLOSE, struct.pack(">H", code))


class Broken(Exception):
    """The app sent something that isn't the protocol, or far too much of it."""


class Reader:
    """Bytes from the app in, whole messages out.

    ``feed`` returns ``(opcode, payload)`` pairs: ``TEXT`` / ``BINARY`` once a
    message is complete (its pieces joined), and ``PING`` / ``PONG`` /
    ``CLOSE`` as they come."""

    def __init__(self, max_message: int = MAX_MESSAGE) -> None:
        self._buf = bytearray()
        self._parts: list[bytes] = []
        self._kind: int | None = None
        self._size = 0
        self._max = max_message

    def feed(self, data: bytes) -> list[tuple[int, bytes]]:
        self._buf += data
        out: list[tuple[int, bytes]] = []
        while True:
            got = self._one()
            if got is None:
                return out
            fin, opcode, payload = got
            if opcode >= 0x8:
                if not fin or len(payload) > 125 or opcode not in (CLOSE, PING, PONG):
                    raise Broken("control")
                out.append((opcode, payload))
                continue
            if opcode in (TEXT, BINARY):
                if self._kind is not None:
                    raise Broken("a new message inside another")
                self._kind = opcode
            elif opcode != 0x0 or self._kind is None:
                raise Broken("opcode")
            self._size += len(payload)
            if self._size > self._max:
                raise Broken("too big")
            self._parts.append(payload)
            if fin:
                out.append((self._kind, b"".join(self._parts)))
                self._parts, self._kind, self._size = [], None, 0

    def _one(self) -> tuple[bool, int, bytes] | None:
        buf = self._buf
        if len(buf) < 2:
            return None
        if buf[0] & 0x70:
            raise Broken("an extension nobody asked for")
        fin, opcode = bool(buf[0] & 0x80), buf[0] & 0x0F
        masked, n = bool(buf[1] & 0x80), buf[1] & 0x7F
        at = 2
        if n == 126:
            if len(buf) < 4:
                return None
            n, at = struct.unpack(">H", buf[2:4])[0], 4
        elif n == 127:
            if len(buf) < 10:
                return None
            n, at = struct.unpack(">Q", buf[2:10])[0], 10
        if n > self._max:
            raise Broken("too big")
        key = b""
        if masked:  # a server shouldn't, but it is harmless to undo
            if len(buf) < at + 4:
                return None
            key, at = bytes(buf[at : at + 4]), at + 4
        if len(buf) < at + n:
            return None
        payload = bytes(buf[at : at + n])
        del buf[: at + n]
        if key and n:
            stretched = (key * (n // 4 + 1))[:n]
            payload = (int.from_bytes(payload, "big") ^ int.from_bytes(stretched, "big")).to_bytes(n, "big")
        return fin, opcode, payload


__all__ = ["BINARY", "CLOSE", "PING", "PONG", "TEXT", "Broken", "Reader", "accept_for", "close_frame", "frame", "new_key"]
