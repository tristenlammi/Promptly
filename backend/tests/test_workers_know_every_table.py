"""Each worker is its own process and imports little. A table that points at one it
never heard of (``tasks.home_id`` at ``homes``) made its first write fail."""
from __future__ import annotations

import subprocess
import sys

import pytest


@pytest.mark.parametrize("worker", ["app.tasks.worker", "app.tasks.media_worker", "app.mail.worker"])
def test_a_bare_worker_knows_every_table_its_tables_point_at(worker):
    code = (
        f"import {worker}\n"
        "from app.database import Base\n"
        "[fk.column for t in Base.metadata.tables.values() for fk in t.foreign_keys]\n"
        "assert 'homes' in Base.metadata.tables"
    )
    got = subprocess.run([sys.executable, "-W", "ignore", "-c", code], capture_output=True, text=True, timeout=120)
    assert got.returncode == 0, got.stderr[-800:]
