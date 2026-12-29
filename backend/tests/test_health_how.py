"""The sentence at the top of Health: the same words for the same numbers, on
the server and on the page (``frontend/src/items/kinds/health/how.test.ts``
reads the same table)."""
from __future__ import annotations

import copy
import json
import pathlib
from datetime import datetime, timedelta

import pytest

from app.items.kinds.health import how as H
from app.items.kinds.health.lines import LINES, country_of, line_for
from app.items.kinds.health.models import HealthData

TABLE = json.loads((pathlib.Path(__file__).parent / "health_how_cases.json").read_text(encoding="utf-8"))
NOW = datetime.fromisoformat(TABLE["now"])


def build(case: dict) -> dict:
    rows = []
    for s in case["series"]:
        days = list(range(s["ago"][0], s["ago"][1] - 1, -s["every"]))
        n = max(1, len(days) - 1)
        for i, d in enumerate(days):
            at = f"{(NOW - timedelta(days=d)).date()}T07:00:00+11:00"
            mid = lambda a, b: a + (b - a) * i / n  # noqa: B023, E731
            r = {"id": f"{s['metric']}{d}_{i}", "metric": s["metric"], "at": at}
            if s["metric"] == "bp":
                r.update(sys=int(mid(s["from"][0], s["to"][0]) + 0.5), dia=int(mid(s["from"][1], s["to"][1]) + 0.5))
            else:
                r["value"] = mid(s["from"], s["to"])
            rows.append(r)
    rows += [{"id": f"r{i}", **r} for i, r in enumerate(case.get("readings", []))]
    settings = {"today_tiles": case["follow"], **({"bp_target": case["target"]} if case.get("target") else {})}
    return HealthData.model_validate({
        "readings": sorted(rows, key=lambda r: r["at"]), "settings": settings, "profile": {"birth_date": case.get("birth")},
        "symptoms": [{"id": f"s{i}", **s} for i, s in enumerate(case.get("symptoms", []))],
    }).model_dump(mode="json")


@pytest.mark.parametrize("case", TABLE["cases"], ids=lambda c: c["name"])
def test_the_sentence(case: dict):
    data = build(case)
    before = copy.deepcopy(data)
    got = H.how(data, NOW, case["country"])
    assert "".join(f"[{p['t']}]" if p.get("m") else p["t"] for p in got["parts"]) == case["says"]
    assert got["tone"] == case["tone"]
    assert H.how(data, NOW, case["country"]) == got and data == before


def test_never_calm_on_a_day_with_a_warning():
    for case in TABLE["cases"]:
        for r in ({"metric": "bp", "sys": 190, "dia": 100}, {"metric": "glucose", "value": 2.8}):
            data = build(case)
            data["readings"].append({"id": "now", "at": "2026-12-29T08:55:00+11:00", "value": None, "src": "", **r})
            got = H.how(data, NOW, case["country"])
            assert got["tone"] == "warn" and "steady" not in got["text"], case["name"]


def test_it_never_advises_or_diagnoses():
    said = " ".join(c["says"].lower() for c in TABLE["cases"])
    for word in ("should", "must", "stop", "medicine", "hypertension", "diabetes", "stage", "obese", "abnormal", "danger", "because", "!"):
        assert word not in said


@pytest.mark.parametrize(("place", "zone", "want"), TABLE["places"])
def test_which_country(place: str, zone: str, want: str):
    assert country_of(place, zone) == want


def test_every_line_names_its_source():
    for key, ln in LINES.items():
        assert ln.source and 2015 < ln.year <= 2026 and 120 <= ln.sys <= 140 and 75 <= ln.dia <= 90, key
    d = HealthData().model_dump(mode="json")
    assert line_for(d, "AU", NOW.date())["words"] == "the usual line in Australia"
    assert line_for(d, "nowhere", NOW.date())["words"] == "the usual line"
