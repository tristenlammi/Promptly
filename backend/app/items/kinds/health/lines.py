"""Which blood pressure is "over the line" for this person.

Countries don't agree, and a reading taken at home counts for a little more
than the same one at the doctor's. So: the home line of the country they live
in, from that country's own guideline, or their own doctor's target when they
have one, which always wins. No line here says anything about one reading;
it's only ever held against an average of several days (``how.py``).

Every number was read in (or, where it says so, quoted from) the guideline
itself on 28 December 2026. A country that couldn't be confirmed isn't here
and gets the general line. The page keeps the same table in ``lines.ts``;
``tests/health_how_cases.json`` holds the two together.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any


@dataclass(frozen=True)
class Line:
    sys: int
    dia: int
    where: str  # "the usual line in Australia"
    source: str
    year: int


LINES: dict[str, Line] = {
    # Table 4.3, "HBPM 135 and/or 85" (at the clinic 140/90). A new edition is on its way.
    "AU": Line(135, 85, "Australia", "National Heart Foundation of Australia, Guideline for the diagnosis and management of hypertension in adults", 2016),
    # 1.2.8, "HBPM average of 135/85 mmHg or higher" (at the clinic 140/90).
    "GB": Line(135, 85, "the UK", "NICE guideline NG136, Hypertension in adults", 2019),
    # Table 5: home 135/85 (at the clinic 140/90).
    "EU": Line(135, 85, "Europe", "European Society of Cardiology, Guidelines for the management of elevated blood pressure and hypertension", 2024),
    # Home 130/80, the same as at the clinic. From the AHA's own summary of the guideline.
    "US": Line(130, 80, "the US", "American Heart Association and American College of Cardiology, High Blood Pressure Guideline", 2025),
    # 130/80, from Hypertension Canada's own summary of the guideline.
    "CA": Line(130, 80, "Canada", "Hypertension Canada, Primary care guideline", 2025),
    # Everybody else: home 135/85.
    "": Line(135, 85, "", "International Society of Hypertension, Global Hypertension Practice Guidelines", 2020),
}
# NICE 1.4.22: from 80 on, an average at home below 145/85.
GB_FROM_80 = Line(145, 85, "the UK after 80", LINES["GB"].source, LINES["GB"].year)

_WORDS: list[tuple[str, tuple[str, ...]]] = [
    ("AU", ("australia", "new south wales")),
    ("GB", ("united kingdom", "great britain", "england", "scotland", "wales", "northern ireland", "uk", "u.k.")),
    ("US", ("united states", "usa", "u.s.a.", "u.s.", "us", "america")),
    ("CA", ("canada",)),
    ("EU", (
        "austria", "belgium", "bulgaria", "croatia", "cyprus", "czechia", "czech republic", "denmark", "estonia", "finland", "france",
        "germany", "greece", "hungary", "iceland", "ireland", "italy", "latvia", "lithuania", "luxembourg", "malta", "netherlands", "the netherlands",
        "norway", "poland", "portugal", "romania", "slovakia", "slovenia", "spain", "sweden", "switzerland",
        "deutschland", "österreich", "schweiz", "nederland", "españa", "italia",
    )),
]
_US_ZONES = (
    "New_York", "Chicago", "Denver", "Los_Angeles", "Phoenix", "Anchorage", "Detroit", "Boise", "Juneau", "Sitka", "Nome", "Adak", "Menominee",
)
_CA_ZONES = ("Toronto", "Vancouver", "Winnipeg", "Edmonton", "Halifax", "St_Johns", "Regina", "Moncton", "Whitehorse", "Yellowknife", "Iqaluit", "Glace_Bay")
# In Europe on the clock, but not one of the countries above.
_NOT_EU = ("Moscow", "Istanbul", "Kaliningrad", "Samara", "Volgograd", "Saratov", "Ulyanovsk", "Astrakhan", "Kirov", "Minsk", "Kiev", "Kyiv", "Simferopol", "Chisinau")
_GB_ZONES = ("London", "Belfast", "Jersey", "Guernsey", "Isle_of_Man")


def country_of(location: str | None, zone: str | None) -> str:
    """The country's key in ``LINES``: what they wrote as where they live
    ("Perth, Australia"), else their time zone, else ""."""
    words = [w.strip().casefold() for w in (location or "").replace("(", ",").replace(")", ",").split(",") if w.strip()]
    for w in reversed(words):  # the country comes last
        for key, names in _WORDS:
            if w in names:
                return key
    if words:
        last = words[-1]
        for key, names in _WORDS:
            if any(len(n) > 4 and last.endswith(" " + n) for n in names):
                return key
    area, _, city = (zone or "").partition("/")
    city = city.rsplit("/", 1)[-1]
    if area == "Australia":
        return "AU"
    if area == "Europe":
        return "GB" if city in _GB_ZONES else "" if city in _NOT_EU else "EU"
    if area == "US" or (area == "America" and (city in _US_ZONES or "/Indiana/" in f"/{zone}/" or "/Kentucky/" in f"/{zone}/" or "/North_Dakota/" in f"/{zone}/")) or zone == "Pacific/Honolulu":
        return "US"
    if area == "Canada" or (area == "America" and city in _CA_ZONES):
        return "CA"
    return ""


def _age(birth: str | None, today: date) -> int | None:
    try:
        b = date.fromisoformat(birth or "")
    except ValueError:
        return None
    return today.year - b.year - ((today.month, today.day) < (b.month, b.day))


def line_for(data: dict, country: str, today: date) -> dict[str, Any]:
    """``{sys, dia, words, source, year, own}``: the line this person's average
    is held against, and how to say which one it is."""
    own = data.get("settings", {}).get("bp_target")
    if own:
        who = (own.get("who") or "").strip()
        return {"sys": own["sys"], "dia": own["dia"], "words": f"the line {who or 'your doctor'} gave you", "source": who or "Your doctor", "year": None, "own": True}
    ln = LINES.get(country) or LINES[""]
    if country == "GB" and (_age(data.get("profile", {}).get("birth_date"), today) or 0) >= 80:
        ln = GB_FROM_80
    return {"sys": ln.sys, "dia": ln.dia, "words": f"the usual line in {ln.where}" if ln.where else "the usual line", "source": ln.source, "year": ln.year, "own": False}
