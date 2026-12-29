"""Write the web app's own copy of the exercise library
(``frontend/src/items/kinds/workout/catalogData.ts``) from the backend's.

    python scripts/workout_catalog.py [--check]
"""
import importlib.util
import json
import sys
import types
from pathlib import Path

root = Path(__file__).resolve().parents[1]
here = root / "backend/app/items/kinds/workout"
out = root / "frontend/src/items/kinds/workout/catalogData.ts"

# Only the two files with the data: the rest of the package needs the server.
pkg = types.ModuleType("workout")
pkg.__path__ = [str(here)]
sys.modules["workout"] = pkg
for name in ("tips", "catalog"):
    spec = importlib.util.spec_from_file_location(f"workout.{name}", here / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[f"workout.{name}"] = mod
    spec.loader.exec_module(mod)

data = json.dumps(sys.modules["workout.catalog"].catalog_payload(), ensure_ascii=False, separators=(",", ":"))
text = f"""/* The built-in exercise library, bundled so the logger works with no
 * connection (at the gym). Written by scripts/workout_catalog.py from backend
 * app/items/kinds/workout/catalog.py — don't edit it here. The server copy
 * (GET /items/k/workout/catalog) is still fetched in the background and
 * wins when it differs, so a stale bundle only matters offline. */
import type {{ Catalog }} from "./types";

export const BUNDLED_CATALOG: Catalog = JSON.parse(
  {json.dumps(data, ensure_ascii=False)},
) as Catalog;
"""
if "--check" in sys.argv:
    sys.exit(0 if out.read_text(encoding="utf8") == text else "catalogData.ts is out of date: run scripts/workout_catalog.py")
out.write_text(text, encoding="utf8", newline="\n")
print(f"{len(data) // 1024} KB written")
