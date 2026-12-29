"""Study's test kit: a scripted model and simulated learners.

:class:`FakeModel` stands in for ``app.study.ai.raw_call``. Every step it
writes has a known right answer (an option whose text is ``RIGHT``, steps
numbered in order, pairs ``L1``↔``R1``…), and it grades a written answer by
the word in it: ``GOOD`` correct, ``HALF`` partial, ``MISC`` wrong with a
misconception, anything else wrong. It writes a whole small lesson at once
(``pack``) of the kinds it is offered.

:func:`run_course` plays a learner through a whole subject and counts what
it took, so tests can show the course really shortens, lengthens and adds a
concept for a gap.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any, Callable

MISC = "mixes up cause and effect"


class FakeModel:
    def __init__(self, units: int = 2, per_unit: int = 3, nature: str = "principle") -> None:
        self.units, self.per_unit, self.nature = units, per_unit, nature
        self.calls: list[dict[str, Any]] = []
        self.garbage: dict[str, int] = {}  # task -> how many unusable answers first
        self.unsuitable = False
        self.gaps = 0
        self.gap_title: str | None = None
        #: Concept number -> the tool the plan gives it (plot, scale, parts, table, code).
        self.tools: dict[int, str] = {}
        self.language: str | None = None
        #: Raw steps to hand back instead of the usual one, by kind (tests of bad figures).
        self.override: dict[str, Any] = {}
        #: Whole answers to hand back instead of the usual one, by task: text, an
        #: object, or something called with the prompt.
        self.instead: dict[str, Any] = {}
        #: Tasks that can't be reached at all.
        self.down: set[str] = set()
        self.made = self.made_steps = 0
        self.learner_right = True

    def tasks(self) -> list[str]:
        return [c["task"] for c in self.calls]

    async def __call__(self, t: Any, task: str, *, system: str, messages: list[dict[str, Any]], max_tokens: int, temperature: float = 0.4) -> str:
        prompt = messages[0]["content"]
        if isinstance(prompt, list):  # with a picture
            prompt = prompt[0].text
        self.calls.append({"task": task, "system": system, "prompt": prompt, "messages": messages})
        if self.garbage.get(task, 0) > 0:
            self.garbage[task] -= 1
            return "Sure! Here is what you asked for."
        if task in self.down:
            from app.study.ai import ModelFailed

            raise ModelFailed("The model couldn't be reached.")
        if task in self.instead:
            got = self.instead[task]
            got = got(prompt) if callable(got) else got
            return got if isinstance(got, str) else json.dumps(got)
        if task == "ask":
            return json.dumps({"reply": "Think of it like a **seesaw**.", "do": None, "wish": ""})
        return json.dumps(self.answer(task, prompt, messages))

    def answer(self, task: str, prompt: str, messages: list[dict[str, str]]) -> dict[str, Any]:
        if task == "plan":
            self.made_steps = 0
            if self.unsuitable:
                return {"suitable": False, "why_not": "Not for this age."}
            return {
                "suitable": True, "title": "Tides", "by_the_end": "By the end you'll read a tide table.", "programming_language": self.language,
                "first": {"title": "Unit 1", "steps": self.steps()}, "later": [{"title": f"Unit {u + 1}", "about": "A unit."} for u in range(1, self.units)],
            }
        if task == "more":
            return {"steps": self.steps()}
        if task == "pack":
            return self.pack(prompt)
        if task == "spares":
            self.made += 1
            return {"checks": [{**raw_step(k), "kind": k, **said(k, f"spare {self.made}.{i}")} for i, k in enumerate(self.kinds(prompt)[:4])]}
        if task == "again":
            return {"body": "You put the sea first, and it does move. But what moves it? The moon."}
        if task == "look":
            return {"working": "…", "answer": "RIGHT", "learner_right": self.learner_right, "say": "You're right, I had that wrong." if self.learner_right else "I worked it out again, and it stands."}
        if task == "change":
            return {"say": "More waves, less history.", "remember": "more waves", "changes": [{"add": {"title": "Big waves", "idea": "Waves.", "nature": "principle"}, "after": None}]}
        if task == "grade":
            text = prompt.split("<learner_answer>")[1].split("</learner_answer>")[0]
            if "GOOD" in text:
                return {"outcome": "correct", "met": [0, 1], "feedback": "Yes, that's it.", "misconception": None}
            if "HALF" in text:
                return {"outcome": "partial", "met": [0], "feedback": "Half of it.", "reveal": "The sea bulges.", "misconception": None}
            if "MISC" in text:
                return {"outcome": "wrong", "met": [], "feedback": "Not quite.", "misconception": {"label": MISC, "detail": "Thinks the effect comes first."}}
            return {"outcome": "wrong", "met": [], "feedback": "No.", "misconception": None}
        if task == "capstone":
            n = len(re.findall(r"^\d+\. ", prompt, re.M))
            points = [{"point": f"uses idea {i}", "concept": i} for i in range(1, n + 1)]
            while len(points) < 3:
                points.append({"point": f"and again idea 1 ({len(points)})", "concept": 1})
            return {"task": "Plan a sail around the tide.", "rubric": points, "model_answer": "Leave on the ebb.", "sources": [1]}
        if task == "grade_capstone":
            text = prompt.split("<learner_answer>")[1].split("</learner_answer>")[0]
            n = len(re.findall(r"^\d+\. ", prompt.split("A good answer makes these points:")[1].split("A model answer")[0], re.M))
            # GOOD: every point. HALF: the first half. LASTONLY: only the last point. Anything else: none.
            met = list(range(n)) if "GOOD" in text else list(range((n + 1) // 2)) if "HALF" in text else [n - 1] if "LASTONLY" in text else []
            return {"outcome": "correct", "met": met, "feedback": "Here is how it went.", "misconception": None}
        if task == "next_subjects":
            return {"next": [{"title": "Ocean currents", "why": "They move the water the tides lift."}, {"title": "Reading charts", "why": "For the sailing."}]}
        if task == "gap":
            self.gaps += 1
            return {
                "title": self.gap_title or f"Cause before effect {self.gaps}", "summary": "What comes first.", "objectives": ["can order cause and effect"],
                "nature": "principle", "reason": "Your answers put the effect first, so we'll sort that out.",
            }
        if task == "student_turn":
            said = messages[0]["content"].split("<conversation>")[1].split("</conversation>")[0]
            last = [line for line in said.splitlines() if line.startswith("TEACHER:")][-1]
            return {"reply": "Oh! So it pulls." if "GOOD" in last else "I still don't get it.", "resolved": "GOOD" in last}
        kind = task.split(":", 1)[1]
        if kind in self.override:
            return self.override[kind]
        if kind == "explore":
            return raw_explore(re.search(r'\{"type": "(plot|scale|parts|table)"', prompt).group(1))
        if kind == "explain" and '"figure"' in prompt:
            tool = re.search(r'\{"type": "(plot|scale|parts|table)"', prompt).group(1)
            return {**raw_step("explain"), "figure": FIGURES[tool]}
        return raw_step(kind)


    # ---------------------------------------------------- a whole small lesson

    def steps(self) -> list[dict[str, Any]]:
        out = []
        for _ in range(self.per_unit):
            self.made_steps += 1
            n = self.made_steps
            out.append({"title": f"Concept {n}", "idea": f"Idea number {n}.", "nature": self.nature, "tool": self.tools.get(n, "none"), "from": [1, 99]})
        return out

    def kinds(self, prompt: str) -> list[str]:
        """The kinds on offer that have a question of their own in ``raw_step``."""
        offered = re.findall(r'^\{"kind": "([a-z_]+)"', prompt, re.M)
        return [k for k in offered if k != "teach_student"]

    def pack(self, prompt: str) -> dict[str, Any]:
        self.made += 1
        kinds = self.kinds(prompt)
        easy = [k for k in kinds if k not in ("explain_back", "scenario")]
        opener = "predict" if "predict" in kinds else easy[0]
        checks = [k for k in kinds if k != "predict"]
        while len(checks) < 5:
            checks.append(checks[len(checks) - 1 if len(checks) % 2 else 0])
        qs = [{**raw_step(k), "kind": k, **said(k, f"q{self.made}.{i}")} for i, k in enumerate(checks[:5])]
        if "explore" in prompt and (m := re.search(r'\{"type": "(plot|scale|parts|table)"', prompt)):
            qs[1] = {"kind": "explore", **self.override.get("explore", raw_explore(m.group(1)))}
        if '"kind": "write_code"' in prompt:
            for i in (1, 3):
                qs[i] = {"kind": "write_code", **raw_step("write_code"), **self.override.get("write_code", {}), "prompt": f"Write `double(n)`, way {self.made}.{i}."}
        hard = "scenario" if "scenario" in kinds else next((k for k in kinds if k in ("number", "spot_error", "build_sentence", "do_it")), easy[-1])
        explain = raw_step("explain")
        if '"figure"' in prompt and (m := re.search(r'\{"type": "(plot|scale|parts|table)"', prompt)):
            explain["figure"] = FIGURES[m.group(1)]
        return {
            "idea": "The moon pulls.", "can": "You can say why the sea rises.",
            "open": {**raw_step(opener), "kind": opener, **said(opener, f"open {self.made}")},
            "explain": {**explain, "from": [1]},
            "ways": [{"title": "Another way", "body": "Think of a magnet."}, {"title": "A third way", "body": "Think of a blanket pulled at one end."}],
            "checks": qs, "hard": {**raw_step(hard), "kind": hard, **said(hard, f"hard {self.made}")},
        }


def said(kind: str, tag: str) -> dict[str, str]:
    """A question's own words, so no two in a lesson are the same."""
    field = {
        "mcq": "question", "predict": "question", "number": "question", "bars": "question", "number_line": "question", "scenario": "question",
        "worked_example": "problem", "spot_error": "intro",
    }.get(kind, "prompt")
    return {field: f"{raw_step(kind)[field]} ({tag})"}


def _opts() -> list[dict[str, str]]:
    return [
        {"text": "RIGHT", "why": "Because it is."},
        {"text": "WRONG 1", "why": "No.", "nudge": "What pulls, and what is pulled?", "misconception": MISC},
        {"text": "WRONG 2", "why": "No."},
        {"text": "WRONG 3", "why": "No."},
    ]


FIGURES: dict[str, dict[str, Any]] = {
    "plot": {"type": "plot", "title": "Height of the tide", "expr": "a*sin(x) + b", "x": {"min": 0, "max": 6, "label": "hours"}, "y": {"label": "metres"},
             "params": [{"name": "a", "label": "range", "min": 0, "max": 4, "step": 0.5, "value": 1}, {"name": "b", "label": "mean level", "min": 0, "max": 4, "step": 1, "value": 0}]},
    "scale": {"type": "scale", "title": "Hours after high water", "min": 0, "max": 12, "step": 0.5, "value": 6, "unit": "h",
              "marks": [{"value": 0, "label": "high"}], "readout": {"label": "fraction of the cycle", "expr": "v / 12.4", "unit": "", "decimals": 2}},
    "parts": {"type": "parts", "title": "The pull", "layout": "row",
              "parts": [{"label": "Moon", "note": "does the pulling"}, {"label": "Near sea", "note": "pulled most"}, {"label": "Earth", "note": "in between"}, {"label": "Far sea", "note": "pulled least"}]},
    "table": {"type": "table", "title": "Tide height", "inputs": [{"name": "r", "label": "range", "min": 0, "max": 10, "step": 1, "value": 2, "unit": "m"}],
              "outputs": [{"label": "high water", "expr": "3 + r / 2", "unit": "m", "decimals": 1}]},
}
GOALS: dict[str, dict[str, Any]] = {
    "plot": {"points": [{"x": 0, "y": 3}], "tolerance": 0.2},  # b = 3
    "scale": {"target": 6, "tolerance": 0.5},  # starts on it: the app moves the start
    "parts": {"part": 1},
    "table": {"output": 0, "target": 7, "tolerance": 0.1},  # r = 8
}


def raw_explore(tool: str) -> dict[str, Any]:
    return {"prompt": "Work the figure.", "figure": FIGURES[tool], "goal": GOALS[tool], "explain": "Because of the pull.", "hints": ["Try the other way."]}


def raw_step(kind: str) -> dict[str, Any]:
    """A valid raw step of ``kind``, as the model would write it."""
    hints = ["Think about the moon.", "It pulls."]
    return {
        "explain": {"title": "The idea", "body": "The moon pulls the sea.", "key_points": ["It pulls."],
                    "diagram": {"type": "flow", "title": "Pull", "nodes": [{"id": "a", "label": "Moon"}, {"id": "b", "label": "Sea"}]}, "sources": [1]},
        "predict": {"setup": "The moon is overhead.", "question": "What happens?", "options": _opts(), "correct": 0, "reveal": "The sea bulges.", "hints": hints},
        "mcq": {"question": "Which is it?", "options": _opts(), "correct": 0, "reveal": "It is RIGHT.", "hints": hints, "sources": [1]},
        "order_steps": {"prompt": "Order these.", "steps": ["1 first", "2 second", "3 third", "4 fourth"], "explain": "In that order.", "hints": hints},
        "match_pairs": {"prompt": "Match these.", "pairs": [{"left": f"L{i}", "right": f"R{i}"} for i in (1, 2, 3, 4)], "explain": "So.", "hints": hints},
        "spot_error": {"intro": "One line is wrong.", "lines": ["fine a", "fine b", "ERROR here", "fine c"], "error": 2, "explain": "That one.",
                       "correction": "fixed", "misconception": MISC, "hints": hints},
        "worked_example": {"problem": "Work it out.", "steps": [
            {"text": "Start.", "blank": False},
            {"blank": True, "question": "Next?", "options": ["RIGHT", "WRONG 1", "WRONG 2"], "correct": 0, "why": "Because."},
        ], "hints": hints},
        "explain_back": {"prompt": "Explain it to a friend.", "rubric": ["the moon pulls", "the sea bulges"], "model_answer": "The moon pulls the sea.", "hints": hints},
        "scenario": {"scenario": "You are at the beach.", "question": "Why is the water high?", "rubric": ["the moon pulls", "the sea bulges"],
                     "model_answer": "The moon.", "hints": hints},
        "teach_student": {"student_name": "Sam", "opening": "I think the sea pushes the moon.", "misconception": MISC,
                          "rubric": ["the moon pulls", "not the other way"], "model_answer": "It is the moon that pulls."},
        "write_code": {"prompt": "Write `double(n)`.", "starter": "function double(n) {\n  // your code\n}", "solution": "function double(n) {\n  return n * 2;\n}",
                       "checks": [{"call": "double(2)", "expect": 4, "label": "doubles 2"}, {"call": "double(0)", "expect": 0, "label": "keeps 0"},
                                  {"call": "double(-3)", "expect": -6, "label": "works below zero"}],
                       "explain": "Multiply by two.", "hints": hints},
        "number": {"question": "What is a quarter and two quarters?", "answer": "3/4", "calc": "1/4 + 2/4", "wrong": [{"answer": "3/8", "nudge": "The pieces stay the same size."}],
                   "explain": "Three quarters.", "hints": hints},
        "bars": {"mode": "add", "question": "Put them together.", "a": "1/2", "b": "1/4", "wrong": [{"answer": "2/6", "nudge": "Cut the half in two first."}], "explain": "Three quarters.", "hints": hints},
        "number_line": {"question": "Where is five quarters?", "from": "0", "to": "2", "step": "1/4", "marks": ["0", "1", "2"], "answer": "5/4", "explain": "One step past one.", "hints": hints},
        "build_sentence": {"prompt": "Say: I want water.", "sentence": ["Yo", "quiero", "agua"], "extra": ["quieres"], "lang": "es", "explain": "Quiero is I want.", "hints": hints},
        "tap_notes": {"prompt": "Play C and E.", "notes": ["C4", "E4"], "in_order": False, "explain": "Two keys up.", "hints": hints},
        "do_it": {"prompt": "Clap it four times.", "how": ["Slowly."], "seconds": 30, "explain": "In time."},
    }[kind]


def install(monkeypatch: Any, model: FakeModel | None = None) -> FakeModel:
    """Put the fake model in. Builds don't start by themselves: call
    ``course.build(id)``."""
    from app.study import ai, service, sources

    model = model or FakeModel()

    async def resolve(db: Any, user: Any, job: str = "write") -> ai.Teacher:
        return ai.Teacher(None, "fake", user)

    async def no_web(db: Any, user: Any, query: str) -> list[Any]:
        return []

    monkeypatch.setattr(ai, "resolve", resolve)
    monkeypatch.setattr(ai, "raw_call", model)
    monkeypatch.setattr(service, "start_build", lambda subject_id: None)
    monkeypatch.setattr(ai, "can_see", lambda t: True)
    # Nothing is written ahead by itself either: ``service.prepare_ahead(session_id, user_id)``.
    monkeypatch.setattr(service, "start_ahead", lambda session_id, user_id: None)
    monkeypatch.setattr(sources, "search", no_web)
    return model


# ------------------------------------------------------------------ answers


def answer_for(step: Any, how: str) -> dict[str, Any]:
    """The answer a learner gives to ``step`` (a ``StudyStep``): ``good``,
    ``bad`` or ``misc`` (wrong in the way that shows the misconception)."""
    pub, kind = step.payload["public"], step.kind
    good = how == "good"

    def pick(options: list[dict[str, str]]) -> str:
        want = "RIGHT" if good else "WRONG 1" if how == "misc" else "WRONG 2"
        return next((o["id"] for o in options if o["text"] == want), next(o["id"] for o in options if o["text"] != "RIGHT"))

    if kind == "explain":
        return {}
    if kind in ("mcq", "predict"):
        return {"option_id": pick(pub["options"])}
    if kind == "order_steps":
        ids = [i["id"] for i in sorted(pub["items"], key=lambda i: i["text"])]
        return {"order": ids if good else list(reversed(ids))}
    if kind == "match_pairs":
        right = {r["text"]: r["id"] for r in pub["right"]}
        pairs = {x["id"]: right["R" + x["text"][1:]] for x in pub["left"]}
        if not good:
            ids = list(pairs)
            vals = [pairs[i] for i in ids]
            pairs = dict(zip(ids, vals[1:] + vals[:1]))
        return {"pairs": pairs}
    if kind == "spot_error":
        lines = pub["lines"]
        return {"line_id": next(x["id"] for x in lines if ("ERROR" in x["text"]) == good)}
    if kind == "worked_example":
        return {"blanks": {s["id"]: pick(s["options"]) for s in pub["steps"] if s["blank"]}}
    if kind == "explore":
        key = step.payload["key"]
        if good:
            return dict(key["solution"])
        fig = key["figure"]
        if fig["type"] == "parts":
            return {"part_id": next(p["id"] for p in fig["parts"] if p["id"] != key["goal"]["part_id"])}
        if fig["type"] == "scale":
            return {"value": fig["value"]}
        return {"values": {c["name"]: c["value"] for c in (fig["params"] if fig["type"] == "plot" else fig["inputs"])}}
    if kind == "write_code":
        ids = [c["id"] for c in pub["run"]["checks"]]
        return {"code": "function double(n) { return n * 2; }" if good else "function double(n) {}", "results": {i: good for i in ids}, "output": "", "error": ""}
    if kind == "number":
        return {"text": "3/4" if good else "3/8"}
    if kind == "bars":
        return {"text": "3/4" if good else "2/6"}
    if kind == "number_line":
        return {"value": "5/4" if good else "1/2"}
    if kind == "build_sentence":
        ids = {t["text"]: t["id"] for t in pub["tiles"]}
        return {"order": [ids[w] for w in (("Yo", "quiero", "agua") if good else ("Yo", "quieres", "agua"))]}
    if kind == "tap_notes":
        return {"notes": [60, 64] if good else [60, 62]}
    if kind == "do_it":
        return {"went": "easy" if good else "hard"}
    if kind in ("explain_back", "scenario", "capstone"):
        return {"text": {"good": "GOOD answer", "misc": "MISC answer", "half": "HALF answer", "last": "LASTONLY answer"}.get(how, "a poor answer")}
    return {}


async def answer(db: Any, user: Any, step: Any, how: str, confidence: int | None = None, second: str | None = None) -> dict[str, Any]:
    """Answer a step. A miss that leaves it open is followed by a second go
    (``second``, else the same again)."""
    from app.study import service

    if step.kind == "teach_student":
        await service.student_turn(db, user, step.id, {"good": "GOOD: the moon pulls.", "misc": "MISC"}.get(how, "dunno"))
    out = await service.answer_step(db, user, step.id, answer_for(step, how), confidence)
    if out["step"].status == "pending":
        out = await service.answer_step(db, user, step.id, answer_for(step, second or how), confidence)
    return out


async def make_subject(db: Any, user: Any, **over: Any) -> Any:
    """A course, planned."""
    from app.study import course

    data = {"title": "Tides", "goal": "", "prior": "", "depth": "overview", "level": "adult", "use_web": False, "file_ids": [], "note_ids": [], **over}
    s = await course.create(db, user, data)
    await course.build(s.id)
    await db.refresh(s)
    return s


async def teach_all(db: Any, user: Any, subject: Any) -> None:
    """Every chapter planned, every step known (for tests of what comes after)."""
    from app.study import base, course, service

    while await course.next_chapter(db, subject, await base.concepts_of(db, subject.id)) is not None:
        await course.plan_more(subject.id, user.id)
    for c in await base.concepts_of(db, subject.id):
        c.state, c.mastery, c.evidence_count, c.production_ok, c.mastered_at = "mastered", 0.9, 3, 1, base.now()
        service._schedule(c, "lesson", user)
    await db.commit()


Policy = Callable[[Any, Any, int], tuple[str, int | None]]
"""(step, concept row, graded answers so far on this concept) -> (how, confidence)"""


async def run_course(db: Any, user: Any, subject: Any, policy: Policy, max_steps: int = 400) -> dict[str, Any]:
    """Play ``policy`` until the subject is complete. Returns what it took."""
    from app.study import service
    from app.study.models import StudyConcept

    out = {"steps": 0, "graded": 0, "sessions": 0, "changes": [], "kinds": [], "complete": False}
    seen: dict[uuid.UUID, int] = {}
    while out["steps"] < max_steps:
        await db.refresh(subject)
        if subject.status == "complete":
            out["complete"] = True
            break
        se = await service.start_lesson(db, user, subject, minutes=20)
        out["sessions"] += 1
        before = out["steps"]
        while out["steps"] < max_steps:
            st = await service.next_step(db, user, se, subject)
            if st is None:
                break
            concept = await db.get(StudyConcept, st.concept_id)
            how, conf = policy(st, concept, seen.get(st.concept_id, 0))
            res = await answer(db, user, st, how, conf)
            out["steps"] += 1
            out["kinds"].append((concept.title, st.kind, st.role, how))
            if st.kind != "explain":
                out["graded"] += 1
                if st.role not in ("recall", "capstone"):
                    seen[st.concept_id] = seen.get(st.concept_id, 0) + 1
            out["changes"] += res["changes"]
        if out["steps"] == before:
            break  # nothing left that can be taught
    return out


def strong(step: Any, concept: Any, n: int) -> tuple[str, int | None]:
    return "good", 3


def weak(step: Any, concept: Any, n: int) -> tuple[str, int | None]:
    """Misses the first two graded answers on every concept, then gets it."""
    if step.role == "recall":
        return "good", 2
    return ("bad", 1) if n < 2 else ("good", 2)
