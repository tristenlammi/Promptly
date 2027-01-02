#!/usr/bin/env bash
# A real Promptly server on a Mac without Docker, for `mac-browse.mjs filling`: its database and
# its backend on port 8000, all of it in one new folder, with one made-up person. Prints nothing
# secret: who they are is written to <folder>/person.json. For GitHub's Macs, whose own brew it
# uses; not for anyone's computer.
#
#   scripts/mac-promptly.sh <folder>        (python 3.11 first in the PATH)
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$1"
at="$(cd "$1" && pwd)"

(python -m venv "$at/py" && "$at/py/bin/pip" install -q --disable-pip-version-check -r "$here/backend/requirements.txt") & packages=$!
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1
get() { brew install -q "$@" >>"$at/brew.log" 2>&1 || { tail -20 "$at/brew.log"; exit 1; }; }
get pgvector redis pango
# The newest Postgres that pgvector was made for.
made="$(ls "$(brew --prefix pgvector)/share" | grep '^postgresql@' | sort -V | tail -1)"
get "$made"
wait $packages

pg="$(brew --prefix "$made")/bin"
"$pg/initdb" -D "$at/db" -U promptly --auth=trust >/dev/null
"$pg/pg_ctl" -D "$at/db" -o "-p 5433 -k $at" -l "$at/db.log" -w start >/dev/null
"$pg/createdb" -h 127.0.0.1 -p 5433 -U promptly promptly
redis-server --port 6380 --save "" --daemonize yes --dir "$at" >/dev/null

cat >"$at/env" <<EOT
export DATABASE_URL=postgresql+asyncpg://promptly:x@127.0.0.1:5433/promptly
export REDIS_URL=redis://127.0.0.1:6380/0
export SECRET_KEY=$(openssl rand -hex 32)
export SEARXNG_ENABLED=false TUS_ENABLED=false
export PROMPTLY_UPLOAD_ROOT=$at/uploads PROMPTLY_BACKUP_DIR=$at/backups PROMPTLY_OFFSITE_DIR=$at/offsite PASSWORDS_JOIN_KEY_DIR=$at/join
export DYLD_FALLBACK_LIBRARY_PATH=$(brew --prefix)/lib
EOT
. "$at/env"
mkdir -p "$at/uploads" "$at/backups" "$at/join"
cd "$here/backend"
"$at/py/bin/python" -m app.bootstrap >"$at/bootstrap.log" 2>&1 || { tail -40 "$at/bootstrap.log"; exit 1; }
"$at/py/bin/python" - >"$at/person.json" <<'PY'
import asyncio, json, secrets, sys
import app.db_models
from app.auth.models import User
from app.auth.utils import hash_password
from app.database import SessionLocal

async def main():
    async with SessionLocal() as db:
        for name, role in (("root", "admin"), ("anna", "user")):
            password = "Mac-" + secrets.token_urlsafe(16) + "!9"
            db.add(User(email=f"{name}@example.com", username=name, password_hash=hash_password(password), role=role, settings={"features_chosen": True}))
        await db.commit()
    print(json.dumps({"email": "anna@example.com", "password": password}))

asyncio.run(main())
PY
nohup "$at/py/bin/uvicorn" app.main:app --host 127.0.0.1 --port 8000 --workers 1 >"$at/backend.log" 2>&1 &
for _ in $(seq 60); do curl -sf http://127.0.0.1:8000/api/health >/dev/null && { echo "Promptly is up"; exit 0; }; sleep 1; done
tail -40 "$at/backend.log"
exit 1
