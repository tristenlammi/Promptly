"""Study's rules: how evidence moves mastery, what is taught next, and when
the course changes. Pure functions over plain values — no database, no
model — so every rule here is tested directly (``tests/test_study_rules.py``).

The model never decides any of this. It writes a step, or grades a written
answer; these rules decide what that means.

Mastery (0–1 per concept)
-------------------------
One graded answer is one piece of evidence::

    score   = 1 correct · 0.5 partial · 0 wrong
              (a written answer is scored by how much of it was there:
              partial 0.4 to 0.8, wrong 0 to 0.3, by the share of points made)
    score  *= 0.7 for each hint used, and for a second go
    weight  = how much the kind of step proves (KIND_WEIGHT)
    weight *= 0.6 when the answer was right but the learner said "guessing"
    mastery += RATE * weight * (score - mastery)      (RATE_DOWN when that lowers it
              on a concept still being learned: one poor answer shouldn't undo
              what several good ones showed. A learned concept that is missed at
              a recall or review falls at the full rate: that is forgetting.)
    mastery *= 0.85 when the answer was wrong and the learner said "sure"

A concept is **mastered** when mastery ≥ GATE, with at least MIN_EVIDENCE
graded answers, at least one of them a right answer in the learner's own
words or work (a *production* step: writing, but as much a number worked out,
a bar shaded, a sentence built). A test-out step that is answered right
with no hints masters it on the spot. Something for the hands (``physical``)
is judged by the learner, so it takes three goes instead.

What comes first is never held against anyone: the try before an explanation
(``open``) counts when it is right and is forgotten when it isn't.

A small lesson
--------------
The questions of a concept are written together (``packs.py``), so choosing the
next one (:func:`next_item`) needs no model: something to try, the short
explanation, then checks from easy to hard, of kinds the last few steps didn't
use. How much fits is counted in time, not in steps (:data:`SECONDS`).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Iterable, Sequence

RATE = 0.6
RATE_DOWN = 0.4
GATE = 0.7
MIN_EVIDENCE = 2
#: Entering a concept at or above this (an earlier placement check said
#: "probably known"): no explanation first, straight to a question.
COMPRESS_AT = 0.6
#: A mastered concept that a recall step drops below this is taught again.
RELEARN_BELOW = 0.4
#: For something done with the hands, on the learner's own word (three times).
PHYSICAL_GATE = 0.6
KNOWN_MASTERY = 0.85

#: Steps spent on one concept in one session before it is parked for later.
PARK_AFTER = 7
#: A recall step on something learned earlier, every this many graded steps.
RECALL_EVERY = 4
#: A lesson is about this many steps when nobody said how long they have.
SESSION_STEPS = 12
#: How long they can say they have, in minutes.
MINUTES = (5, 10, 20)
#: What a kind of step takes, about, in seconds.
SECONDS = {
    "explain": 45, "predict": 30, "mcq": 25, "order_steps": 40, "match_pairs": 45, "explore": 45, "spot_error": 40, "worked_example": 60,
    "explain_back": 90, "scenario": 110, "teach_student": 150, "write_code": 180, "number": 35, "bars": 45, "number_line": 25,
    "build_sentence": 30, "tap_notes": 30, "do_it": 120, "capstone": 240,
}
#: The share of a lesson that may go to what is due from earlier ones.
REVIEW_SHARE = 0.25
#: Steps the lesson looks back over so as not to ask in the same way again.
RECENT = 6

MAX_GAPS_PER_CONCEPT = 2
MAX_GAPS_PER_SUBJECT = 8

UNGRADED = ("explain",)
RECOGNITION = ("predict", "mcq", "order_steps", "match_pairs", "explore")
PRODUCTION = (
    "explain_back", "spot_error", "worked_example", "scenario", "teach_student", "write_code",
    "number", "bars", "number_line", "build_sentence", "tap_notes",
)
#: Done away from the screen; the learner says how it went.
SELF_JUDGED = ("do_it",)
#: Asks for sentences. A child is never made to write these to get on.
WRITING = ("explain_back", "scenario", "teach_student")
#: What a concept can be given to work with: a figure to play with, or code to run.
FIGURE_TOOLS = ("plot", "scale", "parts", "table")
TOOLS = FIGURE_TOOLS + ("code",)
#: The kinds that use one.
WITH_TOOL = ("explore", "write_code")
KINDS = UNGRADED + RECOGNITION + PRODUCTION + SELF_JUDGED
NATURES = ("fact", "process", "principle", "skill", "language", "physical")

KIND_WEIGHT = {
    "predict": 0.5,
    "mcq": 0.7,
    "order_steps": 0.7,
    "match_pairs": 0.7,
    "explore": 0.8,
    "spot_error": 0.9,
    "worked_example": 0.9,
    "explain_back": 1.0,
    "scenario": 1.0,
    "teach_student": 1.0,
    "write_code": 1.0,
    "number": 0.9,
    "bars": 0.9,
    "number_line": 0.8,
    "build_sentence": 0.9,
    "tap_notes": 0.8,
    "do_it": 0.5,
}
OUTCOME_SCORE = {"correct": 1.0, "partial": 0.5, "wrong": 0.0}


# ------------------------------------------------------------------ mastery


@dataclass
class Evidence:
    kind: str
    outcome: str  # correct | partial | wrong
    hints: int = 0
    confidence: int | None = None  # 1 guessing · 2 think so · 3 sure
    test_out: bool = False
    #: A written answer: the share of the points a good answer makes that this one made (0–1).
    credit: float | None = None
    #: The try before any explanation: a miss there is no evidence.
    before: bool = False


@dataclass
class ConceptState:
    """What the rules need to know about one concept."""

    id: str
    position: float
    mastery: float = 0.0
    state: str = "new"  # new | learning | mastered | known
    nature: str = "principle"
    prereqs: tuple[str, ...] = ()
    evidence_count: int = 0
    production_ok: int = 0
    origin: str = "planned"
    #: "" or one of TOOLS: the concept suits a figure to play with, or code to write.
    tool: str = ""
    last_seen: float = 0.0  # any increasing number; smaller = longer ago

    @property
    def done(self) -> bool:
        return self.state in ("mastered", "known")


def score_of(ev: Evidence) -> float:
    base = OUTCOME_SCORE[ev.outcome]
    if ev.credit is not None:
        credit = min(1.0, max(0.0, ev.credit))
        if ev.outcome == "partial":
            base = 0.4 + 0.4 * credit
        elif ev.outcome == "wrong":
            base = 0.3 * credit
    return base * (0.7 ** max(0, ev.hints))


def update_mastery(mastery: float, ev: Evidence, *, settled: bool = False) -> float:
    """Mastery after one piece of evidence (see the module docstring).
    ``settled``: the concept was already learned (a recall or a review)."""
    if ev.kind in UNGRADED or (ev.before and ev.outcome != "correct"):
        return mastery
    weight = KIND_WEIGHT[ev.kind]
    if ev.outcome == "correct" and ev.confidence == 1:
        weight *= 0.6
    score = score_of(ev)
    new = mastery + (RATE if score >= mastery or settled else RATE_DOWN) * weight * (score - mastery)
    if ev.outcome == "wrong" and ev.confidence == 3:
        new *= 0.85
    return round(min(1.0, max(0.0, new)), 4)


def apply_evidence(c: ConceptState, ev: Evidence) -> ConceptState:
    """``c`` after ``ev``: mastery, counters and state."""
    if ev.kind in UNGRADED or (ev.before and ev.outcome != "correct"):
        if c.state == "new":
            c.state = "learning"
        return c
    c.mastery = update_mastery(c.mastery, ev, settled=c.done)
    c.evidence_count += 1
    clean = ev.outcome == "correct" and ev.hints == 0
    if ev.kind in PRODUCTION and ev.outcome == "correct":
        c.production_ok += 1
    if ev.test_out and clean and ev.confidence != 1:
        c.mastery = max(c.mastery, KNOWN_MASTERY)
        c.state = "mastered"
        return c
    if c.done:
        if c.mastery < RELEARN_BELOW:
            c.state = "learning"
            c.production_ok = 0
            c.evidence_count = 0
        return c
    c.state = "mastered" if passes_gate(c) else "learning"
    return c


def passes_gate(c: ConceptState) -> bool:
    if c.nature == "physical" and not c.production_ok:
        return c.mastery >= PHYSICAL_GATE and c.evidence_count >= 3
    return c.mastery >= GATE and c.evidence_count >= MIN_EVIDENCE and c.production_ok >= 1


# --------------------------------------------------------------- what's next


def available(concepts: Sequence[ConceptState]) -> list[ConceptState]:
    """Concepts that can be taught now: not done, everything they depend on done."""
    by_id = {c.id: c for c in concepts}
    out = []
    for c in concepts:
        if c.done:
            continue
        if all(by_id[p].done for p in c.prereqs if p in by_id):
            out.append(c)
    return out


def pick_concept(
    concepts: Sequence[ConceptState], *, focus: str | None = None, parked: Iterable[str] = ()
) -> ConceptState | None:
    """The concept to teach next.

    Stay on the one in hand until it passes the gate (or is parked). Then a
    gap concept that is ready (it was added because something else is
    waiting on it), then the weakest one already started, then the next new
    one in course order.
    """
    parked = set(parked)
    ready = [c for c in available(concepts) if c.id not in parked]
    if not ready:
        return None
    for c in ready:
        if c.id == focus:
            return c
    gaps = [c for c in ready if c.origin == "gap"]
    if gaps:
        return min(gaps, key=lambda c: c.position)
    started = [c for c in ready if c.state == "learning"]
    if started:
        return min(started, key=lambda c: (c.mastery, c.position))
    return min(ready, key=lambda c: c.position)


def recall_due(graded_in_session: int, since_recall: int, concepts: Sequence[ConceptState], focus: str | None) -> ConceptState | None:
    """A learned concept to bring back now, or ``None``. One every
    RECALL_EVERY graded steps: the one seen longest ago."""
    if graded_in_session == 0 or since_recall < RECALL_EVERY:
        return None
    done = [c for c in concepts if c.done and c.id != focus]
    if not done:
        return None
    return min(done, key=lambda c: (c.last_seen, c.position))


def should_park(steps_on_concept_in_session: int) -> bool:
    return steps_on_concept_in_session >= PARK_AFTER


# ------------------------------------------------------------------- gaps


def norm_key(label: str) -> str:
    """A misconception's label, normalised so "the same one again" matches."""
    return re.sub(r"[^a-z0-9]+", " ", (label or "").lower()).strip()[:80]


def wants_gap(*, outcome: str, confidence: int | None, misconception_seen: int, wrong_on_concept: int) -> bool:
    """Whether what just happened calls for a new concept on the map.

    A gap is added when the learner got it wrong (or half right) and either
    the same wrong idea has now shown up twice, or once from someone who was
    sure, or they have missed three times on this concept for any reason.
    """
    if outcome == "correct":
        return False
    if misconception_seen >= 2:
        return True
    if misconception_seen >= 1 and confidence == 3 and outcome == "wrong":
        return True
    return wrong_on_concept >= 3


@dataclass
class GapCheck:
    ok: bool
    why: str = ""


def gap_allowed(
    *, title: str, existing_titles: Iterable[str], gaps_for_concept: int, gaps_in_subject: int, target_is_gap: bool
) -> GapCheck:
    """Whether a proposed gap concept may be added (the model proposes, this decides)."""
    t = norm_key(title)
    if len(t) < 3:
        return GapCheck(False, "no title")
    if target_is_gap:
        return GapCheck(False, "a gap concept doesn't get gaps of its own")
    if gaps_for_concept >= MAX_GAPS_PER_CONCEPT:
        return GapCheck(False, "this concept already has its gap concepts")
    if gaps_in_subject >= MAX_GAPS_PER_SUBJECT:
        return GapCheck(False, "the subject already has its gap concepts")
    if t in {norm_key(x) for x in existing_titles}:
        return GapCheck(False, "already on the map")
    return GapCheck(True)


# ------------------------------------------------------------ a small lesson


@dataclass(frozen=True)
class Item:
    """One thing in a concept's small lesson."""

    id: str
    kind: str
    use: str  # open | explain | way | check | hard
    used: bool = False


@dataclass(frozen=True)
class Done:
    """A step already taken on this concept, oldest first."""

    kind: str
    use: str = ""
    outcome: str | None = None  # None: an explanation, or one that counted for nothing


def next_item(
    items: Sequence[Item], c: ConceptState, done: Sequence[Done], recent: Sequence[str] = (), *, pace: int = 0, want: str = "", child: bool = False
) -> Item | None:
    """What to give next from the small lesson on ``c``, or ``None`` when it
    has nothing left that fits. ``recent``: the kinds of the lesson's last
    steps. ``want``: what the learner just asked for (``way``, ``hard``)."""
    left = [i for i in items if not i.used]
    ways = [i for i in left if i.use == "way"]
    checks = [i for i in left if i.use == "check"]
    hard = [i for i in left if i.use == "hard"]

    def pick(pool: Sequence[Item]) -> Item | None:
        # A figure to work or code to run is the best thing this idea has.
        if c.tool and not any(d.kind in WITH_TOOL for d in done):
            tool = next((i for i in pool if i.kind in WITH_TOOL), None)
            if tool is not None:
                return tool
        if c.production_ok == 0 and c.evidence_count >= 1:
            pool = [i for i in pool if i.kind in PRODUCTION or (c.nature == "physical" and i.kind in SELF_JUDGED)] or pool
        if child:
            pool = [i for i in pool if i.kind not in WRITING] or pool
        last = list(recent)[-RECENT:]
        if not pool:
            return None
        if pace < 0:  # easiest first, whatever it is
            return pool[0]
        # The kind seen longest ago; as written (easy to hard) between equals.
        return min(pool, key=lambda i: (last[::-1].index(i.kind) < 1 if i.kind in last else False, last.count(i.kind)))

    if want == "way" and ways:
        return ways[0]
    if want == "hard" and (hard or checks):
        return (hard or checks[::-1])[0]
    told = any(d.use in ("explain", "way") or d.kind == "explain" for d in done)
    if not told:
        tried = next((d for d in reversed(done) if d.use == "open"), None)
        first = next((i for i in left if i.use == "open"), None)
        if c.mastery >= COMPRESS_AT:
            return pick(checks) or (hard[0] if hard else None)
        if first is not None and tried is None:
            return first
        if not (tried is not None and tried.outcome == "correct" and pace > 0):
            # Told now, unless they had it at once and asked for more speed.
            tell = next((i for i in left if i.use == "explain"), None) or (ways[0] if ways else None)
            if tell is not None:
                return tell
    last = done[-1] if done else None
    if last is not None and last.outcome == "wrong" and last.use != "open" and ways:
        return ways[0]
    if pace > 0 and hard and last is not None and last.outcome == "correct":
        return hard[0]
    return pick(checks) or (hard[0] if hard else None)


def test_out_item(items: Sequence[Item]) -> Item | None:
    """The one demanding question for "I know this already": the hard one if
    the learner makes the answer themselves there, else the hardest where they do."""
    asks = [i for i in items if i.use == "hard"] + [i for i in items if i.use == "check"][::-1]
    asks = [i for i in asks if not i.used] or asks
    return next((i for i in asks if i.kind in PRODUCTION), asks[0] if asks else None)


def seconds_of(kind: str, took: float | None = None) -> float:
    """What a step counts for: about what it took, within reason (a page left
    open over lunch isn't an hour of lesson)."""
    about = SECONDS.get(kind, 40)
    return float(about) if took is None else min(max(took, about * 0.4), about * 2.5)


def reviews_that_fit(minutes: int, due: int) -> int:
    """How many due questions open a lesson of this length."""
    return min(due, max(1, int(minutes * 60 * REVIEW_SHARE // SECONDS["mcq"]))) if due > 0 else 0


def time_is_up(minutes: int, spent: float, *, almost: bool) -> bool:
    """Whether to stop here. ``almost``: the idea in hand is one answer from
    done, which is worth another minute."""
    return spent >= minutes * 60 + (75 if almost else 0)


def minutes_left(minutes: int, spent: float) -> int:
    return max(1, -(-int(minutes * 60 - spent) // 60)) if spent < minutes * 60 else 0


# ------------------------------------------------------------------ reviews
#
# A learned concept comes back on a schedule (FSRS, the Flashcards engine).
# The step is written fresh each time; what the answer means is decided here.

#: FSRS ratings.
AGAIN, HARD, GOOD, EASY = 1, 2, 3, 4
#: The most concepts in one review sitting.
REVIEW_BATCH = 20


def review_rating(outcome: str, *, hints: int = 0, confidence: int | None = None, dont_know: bool = False) -> int:
    """The FSRS rating an answer to a review step earns.

    * wrong, or "I don't know": Again
    * half right, or right with a hint or on the second go, or right but "guessing": Hard
    * right and "sure", no hints: Easy
    * right otherwise: Good
    """
    if dont_know or outcome == "wrong":
        return AGAIN
    if outcome == "partial" or hints > 0 or confidence == 1:
        return HARD
    return EASY if confidence == 3 else GOOD


def first_rating(how: str) -> int:
    """The rating that starts a concept's schedule: it was just learned in a
    lesson (Good), shown to be known already (a test-out: Easy), or guessed
    right (Hard: it comes back sooner)."""
    return EASY if how in ("known", "test_out") else HARD if how == "guessed" else GOOD


def review_item(items: Sequence[Item], last_kind: str | None, *, child: bool = False) -> Item | None:
    """A question for a review from what the small lesson has left: one not
    seen yet, of another kind than last time; else the one used longest ago."""
    asks = [i for i in items if i.use in ("check", "hard") and i.kind not in SELF_JUDGED and not (child and i.kind in WRITING)]
    fresh = [i for i in asks if not i.used]
    pool = fresh or asks
    return next((i for i in pool if i.kind != last_kind), pool[0] if pool else None)


def interleave(due: Sequence[tuple[str, str]], limit: int = REVIEW_BATCH) -> list[str]:
    """Due concepts as ``(concept id, subject id)``, most overdue first, into
    the order they are reviewed: subjects taken in turn, so two from the same
    subject are only side by side when nothing else is left."""
    queues: dict[str, list[str]] = {}
    for cid, sid in due:
        queues.setdefault(sid, []).append(cid)
    out: list[str] = []
    while len(out) < limit and any(queues.values()):
        for sid in list(queues):
            if queues[sid] and len(out) < limit:
                out.append(queues[sid].pop(0))
    return out


# ---------------------------------------------------------------- capstones
#
# A unit ends with one applied task that needs several of its concepts at
# once; the subject ends with one across the whole course. The model writes
# the task and says which rubric points it met; this decides what that means.

CAPSTONE_PASS = 0.75
CAPSTONE_PARTIAL = 0.4
#: Tries at one capstone before the course moves on anyway.
CAPSTONE_TRIES = 3
#: Most concepts one capstone draws on.
CAPSTONE_CONCEPTS = 6
#: A concept whose points were all missed is set to this and taught again.
REOPEN_MASTERY = 0.35


def capstone_outcome(points: int, met: int) -> str:
    """The task as a whole: correct (passed), partial or wrong."""
    frac = met / points if points else 0.0
    return "correct" if frac >= CAPSTONE_PASS else "partial" if frac >= CAPSTONE_PARTIAL else "wrong"


def capstone_by_concept(point_concepts: Sequence[str], met: Iterable[int]) -> dict[str, str]:
    """Per concept id: correct (every point of its met), partial, or wrong
    (none of its points met: that concept is reopened)."""
    met = set(met)
    total: dict[str, int] = {}
    got: dict[str, int] = {}
    for i, cid in enumerate(point_concepts):
        total[cid] = total.get(cid, 0) + 1
        got[cid] = got.get(cid, 0) + (1 if i in met else 0)
    return {cid: "correct" if got[cid] == n else "wrong" if got[cid] == 0 else "partial" for cid, n in total.items()}


def capstone_settled(cap: dict[str, Any] | None) -> bool:
    return bool(cap) and cap.get("status") in ("passed", "closed")


def capstone_pick(concepts: Sequence[ConceptState], unit_of: dict[str, str], limit: int = CAPSTONE_CONCEPTS) -> list[str]:
    """The concepts a capstone draws on: the least solid one of each unit in
    turn, until there are enough (for one unit: its least solid ones)."""
    by_unit: dict[str, list[ConceptState]] = {}
    for c in sorted(concepts, key=lambda c: c.position):
        by_unit.setdefault(unit_of[c.id], []).append(c)
    for u in by_unit:
        by_unit[u].sort(key=lambda c: (c.mastery, c.position))
    out: list[str] = []
    while len(out) < limit and any(by_unit.values()):
        for u in list(by_unit):
            if by_unit[u] and len(out) < limit:
                out.append(by_unit[u].pop(0).id)
    return out


# ---------------------------------------------------------------- reminders


def nudge_due(local_minutes: int, at_minutes: int, *, sent_today: bool, window: int = 180) -> bool:
    """Whether the daily nudge should go now: at or after the chosen time,
    within ``window`` minutes of it (a server that was down at 17:00 still
    sends at 18:00, never at midnight), and not already sent today."""
    return not sent_today and 0 <= local_minutes - at_minutes <= window


def nudge_wanted(*, due: int, lesson_open: bool, studied_today: bool, recent_subject: bool) -> bool:
    """Whether there is anything to nudge about. Quiet when they have already
    studied today, and when nothing is due and nothing is under way."""
    if studied_today:
        return False
    return due > 0 or lesson_open or recent_subject


def streak(days: Iterable[int], today: int) -> int:
    """Consecutive days studied, ending today or yesterday (day numbers).
    A day not yet studied doesn't break a run that reached yesterday."""
    have = set(days)
    end = today if today in have else today - 1
    n = 0
    while end - n in have:
        n += 1
    return n
