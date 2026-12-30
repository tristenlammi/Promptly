"""A bridge's own store in the backups.

It holds people's sign-ins at the other app and the keys of encrypted chats,
so a restore without it means connecting again. The store is in use all the
time, and copying the file as it lies could catch it half written; SQLite's
own copy can't. The copy goes beside the database dumps, from where every
kind of backup takes it. ``python -m app.bridges.backup`` for the scripts."""
from __future__ import annotations

import logging
import os
import sqlite3
from pathlib import Path

from . import setup
from .kinds import KINDS

logger = logging.getLogger("promptly.bridges")

COPIES = Path("/app/backups/bridges")


def snapshot() -> list[Path]:
    """A fresh copy of every bridge's store. One that fails raises: a backup
    that quietly leaves something out isn't one."""
    out: list[Path] = []
    if not setup.installed():
        return out
    for kind in KINDS.values():
        store = setup.FOLDER / kind.id / "bridge.db"
        if not store.is_file():
            continue
        COPIES.mkdir(parents=True, exist_ok=True)
        os.chmod(COPIES, 0o700)
        fresh, final = COPIES / f"{kind.id}.db.partial", COPIES / f"{kind.id}.db"
        fresh.unlink(missing_ok=True)
        fresh.touch(mode=0o600)
        src = sqlite3.connect(f"file:{store}?mode=rw", uri=True, timeout=30)
        try:
            dst = sqlite3.connect(fresh)
            try:
                src.backup(dst)
                # One plain file, without a log beside it.
                dst.execute("PRAGMA journal_mode=DELETE")
            finally:
                dst.close()
        finally:
            src.close()
        fresh.replace(final)
        out.append(final)
    return out


def forget(kind_id: str) -> None:
    """Somebody signed out: yesterday's copy still has their sign-in."""
    for name in (f"{kind_id}.db", f"{kind_id}.db.partial"):
        try:
            (COPIES / name).unlink(missing_ok=True)
        except OSError as e:
            logger.error("Couldn't remove the copy of the %s bridge's store: %s", kind_id, e)


if __name__ == "__main__":
    for made in snapshot():
        print(made)
