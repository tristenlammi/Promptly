"""The Study app's teacher, for the fake model (see ``server.py``).

``backend/app/study`` asks for JSON in a stated shape; which one is read from
the prompt. The answers are small courses, the same every time:

  - a title with "fraction" gets fractions (skill), "guitar" or "chord" chords
    (physical), "spanish" a café (language), anything else the tides (principle)
  - a tides choice has one right option: the text in ``RIGHT``
  - a written answer is marked by its words: "pull" or GOOD correct, HALF
    partial, "push" or MISC wrong with the same misconception each time,
    anything else wrong
  - "… failcheck" gets unusable answers (the plan fails); "… plaincheck" gets a
    plan but never a usable lesson (a plain step must stand in); "… kidcheck" is
    refused for a child or a teenager; "… slowcheck" takes eight seconds
  - "… figcheck" marks its first concepts for a figure, "… codecheck" is a
    JavaScript course, "… faultcheck" the same with a task whose own answer fails
  - a photo of homework is always the same six sums (five fractions, one in words);
    help with a sum is worked out from the sum, so typed ones work as well

Standard library only.
"""
from __future__ import annotations

import json
import re
import time
from fractions import Fraction

RIGHT = "The moon's gravity pulls the sea towards it"
MISC = "thinks the sea pushes the moon"

_FIGURES = {
    "parts": {"type": "parts", "title": "The Earth and its two bulges", "layout": "row", "parts": [
        {"label": "Moon", "note": "Does the pulling."},
        {"label": "Near-side bulge", "note": "Pulled hardest: the water heaps up towards the moon."},
        {"label": "Earth", "note": "Pulled a middling amount, so it sits between the two bulges."},
        {"label": "Far-side bulge", "note": "Pulled least: it is left behind, and heaps up too."},
    ]},
    "plot": {"type": "plot", "title": "Height of the tide through the day", "expr": "m + (r / 2) * cos(2 * pi * x / 12.4)",
             "x": {"min": 0, "max": 24, "label": "hours after high water"}, "y": {"label": "height (m)"},
             "params": [{"name": "m", "label": "Mean sea level", "unit": "m", "min": 1, "max": 4, "step": 0.5, "value": 2},
                        {"name": "r", "label": "Tidal range", "unit": "m", "min": 0, "max": 6, "step": 0.5, "value": 2}]},
    "table": {"type": "table", "title": "High and low water", "inputs": [
        {"name": "m", "label": "Mean sea level", "unit": "m", "min": 1, "max": 5, "step": 0.5, "value": 3},
        {"name": "r", "label": "Tidal range", "unit": "m", "min": 0, "max": 8, "step": 0.5, "value": 2}],
        "outputs": [{"label": "High water", "expr": "m + r / 2", "unit": "m", "decimals": 2}, {"label": "Low water", "expr": "m - r / 2", "unit": "m", "decimals": 2}]},
    "scale": {"type": "scale", "title": "Hours after high water", "min": 0, "max": 12.5, "step": 0.25, "value": 0, "unit": "h",
              "marks": [{"value": 0, "label": "high water"}, {"value": 12.5, "label": "next high"}],
              "readout": {"label": "Part of the cycle", "expr": "100 * v / 12.4", "unit": "%", "decimals": 0}},
}
_GOALS = {
    "parts": ("Tap the part of the picture that is pulled **least** by the moon.", {"part": 3}),
    "plot": ("High water must reach **5 m**. Set the sliders so the curve passes through the dot.", {"points": [{"x": 0, "y": 5}], "tolerance": 0.2}),
    "table": ("The harbour dries when low water falls to **1 m**. Set the numbers so that low water is exactly 1 m.", {"output": 1, "target": 1, "tolerance": 0.05}),
    "scale": ("Drag the point to when **low water** comes.", {"target": 6.2, "tolerance": 0.5}),
}
_TOOLS = {1: "parts", 2: "plot", 3: "table", 4: "scale"}


def _s(title: str, idea: str, nature: str) -> dict:
    return {"title": title, "idea": idea, "nature": nature, "tool": "none", "from": [1]}


# ---------------------------------------------------------------- the courses

COURSES: dict[str, dict] = {
    "tides": {
        "title": "How tides work", "end": "By the end you'll say when the water will be high at your own beach, and why.",
        "first": ("Why the sea moves", [
            _s("Say what pulls the sea", "The moon's gravity pulls the water towards it, so it heaps up.", "principle"),
            _s("Find the second bulge", "The far side is pulled least, so it is left behind and heaps up too.", "principle"),
            _s("Count the tides in a day", "The Earth turns under both bulges, so most coasts get two highs and two lows.", "process"),
        ]),
        "later": [("Big tides and small tides", "The sun joins in."), ("Tides where you are", "Using it on a real coast.")],
        "more": [_s("Tell a spring tide from a neap", "Sun and moon in line pull together.", "principle"), _s("Read a tide table", "Times and heights for one place.", "principle"),
                 _s("Plan a day around the tide", "Choose when to go, with a margin.", "principle")],
    },
    "fractions": {
        "title": "Fractions", "end": "By the end you'll add and take away any two fractions, and check it with a picture.",
        "first": ("Pieces that match", [
            _s("Add pieces of the same size", "When the pieces are the same size, just count them.", "skill"),
            _s("Add fractions with different bottoms", "Cut the pieces until they are the same size, then count.", "skill"),
            _s("Put a fraction on the number line", "A fraction is a number with its own place.", "skill"),
        ]),
        "later": [("Taking away", "The same trick, the other way round."), ("Whole numbers and fractions together", "Two and a half pizzas.")],
        "more": [_s("Take one fraction from another", "Same size pieces first, then take away.", "skill"), _s("Take away across a whole", "Cut one whole into pieces when you run out.", "skill"),
                 _s("Say which fraction is bigger", "Same size pieces make it easy to see.", "skill")],
    },
    "guitar": {
        "title": "Guitar for the campfire", "end": "By the end you'll play three songs round a fire, without stopping to look at your hand.",
        "first": ("Three easy chords", [
            _s("Hear what makes a chord", "Three notes, each one a jump over its neighbour.", "physical"),
            _s("Change from C to G in time", "Move the hand early, not fast.", "physical"),
            _s("Play D without buzzing", "Fingers on their tips, close to the metal.", "physical"),
        ]),
        "later": [("Strumming", "Down, down, up."), ("Your first song", "Everything together, slowly.")],
        "more": [_s("Strum down on the beat", "The hand keeps moving.", "physical"), _s("Add the up-strum", "It is already on its way back.", "physical"), _s("Strum through a change", "The hand never waits.", "physical")],
    },
    "spanish": {
        "title": "Spanish for a trip", "end": "By the end you'll order, ask the way and chat a little, without a phrase book.",
        "first": ("At the café", [
            _s("Order something to drink", "Quiero, and what you want.", "language"),
            _s("Ask what something costs", "¿Cuánto cuesta?", "language"),
            _s("Say please, thank you and the bill, please", "La cuenta, por favor.", "language"),
        ]),
        "later": [("Finding your way", "Left, right, straight on."), ("Meeting people", "Where are you from?")],
        "more": [_s("Ask where something is", "¿Dónde está…?", "language"), _s("Follow left and right", "Izquierda, derecha.", "language"), _s("Say you are lost", "Estoy perdida.", "language")],
    },
}


def _course(title: str) -> dict:
    t = title.lower()
    for word, key in (("fraction", "fractions"), ("guitar", "guitar"), ("chord", "guitar"), ("spanish", "spanish")):
        if word in t:
            return COURSES[key]
    return COURSES["tides"]


# -------------------------------------------------------------- the questions

_TIDE_OPTIONS = [
    {"text": RIGHT, "why": "Water is free to move, so it heaps up where the pull is strongest."},
    {"text": "The sea pushes the moon away", "why": "The pull goes from the moon to the water.", "nudge": "Which of the two is doing the pulling?", "misconception": MISC},
    {"text": "The wind blows the water up the beach", "why": "Wind makes waves, not tides.", "nudge": "Would there be a tide on a day without wind?"},
    {"text": "The Earth slows down", "why": "It turns at the same speed all day.", "nudge": "The Earth turns steadily. What else is up there?"},
]


def _tides(kind: str, concept: str, i: int) -> dict:
    about = f"{concept}: " if concept else ""
    where = ["on the beach at noon", "with the moon low over the sea", "in a harbour at dawn", "at a river mouth", "on a tiny island", "off a long flat beach"][i % 6]
    return {
        "mcq": {"question": f"You are {where} and the water is at its highest. Why there, and why now?", "options": _TIDE_OPTIONS, "correct": 0, "explain": "The pull is strongest on the side that faces the moon."},
        "predict": {"setup": f"You're standing on the beach, {where}. The moon comes up right over the sea.", "question": "What does the water do over the next hours?", "options": [
            {"text": "It comes up the beach", "why": "It is pulled towards the moon."},
            {"text": "It runs away from the beach", "why": "It would, if the moon pushed.", "nudge": "Does the moon push the water, or pull it?"},
            {"text": "Nothing at all", "why": "Water is free to move.", "nudge": "You've seen the sea rise before. What was in the sky?"}], "correct": 0,
            "reveal": "It rises. The moon's gravity pulls the sea towards it, and the water heaps up."},
        "order_steps": {"prompt": about + "put a tidal day in order, starting at high water.", "steps": ["1. The water stands high", "2. It runs out", "3. The water stands low", "4. It comes back in"], "explain": "High, out, low, in: about six hours for each half."},
        "match_pairs": {"prompt": about + "which goes with which?", "pairs": [{"left": "Flood", "right": "The water rising"}, {"left": "Ebb", "right": "The water falling"},
                        {"left": "Spring tide", "right": "The biggest range"}, {"left": "Neap tide", "right": "The smallest range"}], "explain": "Flood comes in, ebb goes out."},
        "spot_error": {"intro": f"Someone {where} explains the tide. One line isn't right.", "lines": ["The moon pulls on the whole Earth.", "It pulls hardest on the side that faces it.", "So the water there is pushed down.", "And the beach on that side has high water."],
                       "error": 2, "explain": "It is pulled up, not pushed down.", "correction": "So the water there heaps up.", "hints": ["Read each line and picture the water."]},
        "worked_example": {"problem": f"High water {where} was at 6 in the morning. When can you walk out over the sand?", "steps": [
            {"text": "From high water to low water takes about six hours."},
            {"blank": True, "question": "So low water is at about…", "options": ["12 o'clock", "9 o'clock", "6 in the evening"], "correct": 0, "why": "Six hours after 6 is 12."}]},
        "explain_back": {"prompt": f"A friend {where} asks why the water is so high. What do you say?", "rubric": ["the moon pulls the water towards it", "the water heaps up on that side"],
                         "model_answer": "The moon's gravity pulls the sea towards it, so the water heaps up on the side facing the moon.", "hints": ["Start with what is in the sky."]},
        "scenario": {"scenario": f"You left your bag {where}, just above the water. It's 2 in the afternoon and low water.", "question": "How long can it stay there, and why?",
                     "rubric": ["the moon's pull brings the water back up", "about six hours to high water"], "model_answer": "Not much past the afternoon. The moon pulls the water back up, and it's high again about six hours later.", "hints": ["How long from low to high?"]},
        "teach_student": {"student_name": "Sam", "opening": "The sea is much bigger than the moon looks, so the sea pushes the moon around, right?", "misconception": "The sea pushes the moon.",
                          "rubric": ["the moon pulls the sea", "not the other way round"], "model_answer": "It's the moon that pulls. It only looks small because it's far away."},
        "number": {"question": f"High water {where} is at 4 metres and low water at 1 metre. How big is the difference?", "answer": "3", "calc": "4 - 1", "unit": "m", "wrong": [{"answer": "5", "nudge": "That's both together. How far does it fall?"}], "explain": "4 take away 1 is 3."},
    }.get(kind) or {}


#: Sums for the fractions course, by the idea being taught and then one after another.
_SUMS = [("1/4", "2/4"), ("1/5", "3/5"), ("2/8", "3/8"), ("1/6", "4/6"), ("2/9", "5/9"), ("3/10", "4/10"), ("1/7", "2/7"), ("3/12", "4/12")]
_MIXED = [("1/2", "1/4"), ("1/3", "1/6"), ("1/2", "1/3"), ("3/4", "1/8"), ("2/3", "1/6"), ("1/4", "1/3"), ("1/5", "1/2"), ("1/6", "1/4")]
_THINGS = ["a pizza", "a chocolate bar", "a cake", "the garden", "a jug of juice", "a ribbon", "a page of stickers", "a loaf"]


def _wrong(a: Fraction, b: Fraction, a_s: str, b_s: str, minus: bool) -> dict:
    n = [int(x) for x in a_s.split("/")] + [int(x) for x in b_s.split("/")]
    top, bottom = (abs(n[0] - n[2]), abs(n[1] - n[3])) if minus else (n[0] + n[2], n[1] + n[3])
    if not bottom:
        bottom = n[1] * 2
    word = {2: "Halves", 3: "Thirds", 4: "Quarters", 5: "Fifths", 6: "Sixths", 8: "Eighths"}
    if n[1] == n[3]:
        return {"answer": f"{top}/{n[1] + n[3]}", "nudge": "The pieces stayed the same size. Only how many you have changes."}
    return {"answer": f"{top}/{bottom}", "nudge": f"{word.get(n[1], 'These')} and {word.get(n[3], 'those').lower()} aren't the same size of piece. Can you cut them so they match?"}


def _fractions(kind: str, concept: str, i: int) -> dict:
    minus = "take" in concept.lower()
    same = "same size" in concept.lower()
    a, b = (_SUMS if same else _MIXED)[i % 8]
    fa, fb = Fraction(a), Fraction(b)
    if minus and fa < fb:
        a, b, fa, fb = b, a, fb, fa
    got = fa - fb if minus else fa + fb
    thing = _THINGS[i % 8]
    wrong = _wrong(fa, fb, a, b, minus)
    does = f"There is {a} of {thing} left. You eat {b}. How much is left now?" if minus else f"You have {a} of {thing}. Then you get {b} more. How much is that?"
    d = got.denominator
    match kind:
        case "number":
            return {"question": does, "answer": str(got), "calc": f"{a} {'-' if minus else '+'} {b}", "wrong": [wrong] if Fraction(wrong["answer"]) != got else [],
                    "explain": f"Same size pieces first, then {'take away' if minus else 'count'}: {got}.", "hints": ["Are the pieces the same size?", "Draw a bar and cut it."]}
        case "bars":
            return {"mode": "take" if minus else "add", "question": f"Cut the bars until the pieces match. What is ${_tex(a)} {'-' if minus else '+'} {_tex(b)}$?", "a": a, "b": b,
                    "wrong": [wrong] if Fraction(wrong["answer"]) != got else [], "explain": "Cutting doesn't change how much there is. It only makes the pieces match.",
                    "hints": ["Cut both bars until every piece is the same size."]}
        case "number_line":
            t = got if got.denominator in (2, 3, 4, 5, 6, 8) else Fraction(5, 4)
            return {"question": f"Where does {t} go?", "from": "0", "to": "2", "step": f"1/{t.denominator * (2 if t.denominator < 4 else 1)}", "marks": ["0", "1", "2"], "answer": str(t),
                    "wrong": [{"answer": f"1/{t.denominator}", "nudge": f"That is one piece. You need {t.numerator}."}], "explain": f"Count {t.numerator} steps of 1/{t.denominator} from nought.", "hints": [f"How many steps of 1/{t.denominator} make one whole?"]}
        case "worked_example":
            m = max(fa.denominator, fb.denominator) if max(fa.denominator, fb.denominator) % min(fa.denominator, fb.denominator) == 0 else fa.denominator * fb.denominator
            top = int(fa * m)
            return {"problem": f"${_tex(a)} {'-' if minus else '+'} {_tex(b)}$, for {thing}", "steps": [
                {"text": f"Pieces that fit both: cut everything into {m}."},
                {"blank": True, "question": f"How many of those make {a}?", "options": [str(top), str(top + 1), str(max(1, top - 1) if top > 1 else top + 2)], "correct": 0, "why": f"{a} is the same as {top}/{m}."},
                {"text": f"Now the pieces match, so {'take away' if minus else 'count them'}: {got}."}]}
        case "spot_error":
            return {"intro": f"Finn shares out {thing}. One line has a slip in it.", "lines": [f"I want {a} and {b} together.", "The pieces aren't the same size.", "So I add the tops and I add the bottoms.", "Then I check it with a picture."],
                    "error": 2, "explain": "Adding the bottoms changes the size of the pieces.", "correction": "So I cut them until the pieces match.", "hints": ["What happens to the size of a piece?"]}
        case "mcq":
            return {"question": f"Which is the same as a half of {thing}?", "options": [{"text": f"{d if d > 1 else 2}/{2 * d if d > 1 else 4}", "why": "Half of the pieces."},
                    {"text": f"1/{2 * d if d > 1 else 4}", "why": "That is one small piece.", "nudge": "That is only one of the small pieces."}, {"text": f"2/{(2 * d if d > 1 else 4) + 1}", "why": "Not half.", "nudge": "Is that exactly in the middle?"}], "correct": 0, "explain": "Half of any number of pieces is a half."}
        case "order_steps":
            return {"prompt": f"Sharing {thing}: put these in order, smallest first.", "steps": ["1/8", "1/4", "1/2", "3/4"], "explain": "The more pieces you cut, the smaller each one is."}
    return {}


def _tex(f: str) -> str:
    a, b = f.split("/")
    return rf"\frac{{{a}}}{{{b}}}"


def _guitar(kind: str, concept: str, i: int) -> dict:
    chord = [("C", ["C4", "E4", "G4"]), ("G", ["G4", "B4", "D5"]), ("F", ["F4", "A4", "C5"]), ("E minor", ["E4", "G4", "B4"]), ("A minor", ["A4", "C5", "E5"]), ("D minor", ["D4", "F4", "A4"])][i % 6]
    return {
        "tap_notes": {"prompt": f"Find the three notes that make **{chord[0]}**. Start on {chord[1][0][0]}, and each time jump over one.", "notes": chord[1], "in_order": False,
                      "explain": f"{', '.join(n[0] for n in chord[1])}. You made it by leaving notes out.", "hints": [f"Start on {chord[1][0][0]}."]},
        "do_it": {"prompt": ["Change from C to G, once every four beats", "Play G, lift, and play it again", "Play C very slowly, one string at a time"][i % 3], "how": ["Look at the hand that has to move, not the one that strums.", "Slower than you think. In time beats fast."],
                  "seconds": 45, "beat": 60, "notes": ["C3", "G2"], "explain": "The hand learns it while you sleep, too."},
        "order_steps": {"prompt": f"Changing chords, round {i + 1}: what comes first?", "steps": ["1. Loosen the hand", "2. Move all the fingers together", "3. Set them down on their tips", "4. Strum"], "explain": "Loosen first. A tight hand is a slow hand."},
        "mcq": {"question": f"Your {chord[0]} buzzes. What do you try first?", "options": [{"text": "Finger closer to the metal", "why": "It takes much less strength there."}, {"text": "Press as hard as you can", "why": "That only tires the hand.", "nudge": "Where on the neck is it easiest to press?"},
                {"text": "Strum harder", "why": "Then it buzzes louder.", "nudge": "Which hand makes the buzz?"}], "correct": 0, "explain": "Close to the metal, hardly any strength is needed."},
        "spot_error": {"intro": f"Tips for {chord[0]}. One of them makes it harder.", "lines": ["Sit up, neck a little raised.", "Fingers on their tips.", "Lay the thumb over the strings.", "Strum from the wrist."], "error": 2, "explain": "The thumb rests behind the neck.", "correction": "Rest the thumb behind the neck.", "hints": ["Which one gets in the way of a string?"]},
    }.get(kind) or {}


_SPANISH = [
    ("Say: I want a coffee with milk.", ["Quiero", "un", "café", "con", "leche"], ["quieres"], "Quiero is I want. Quieres is you want."),
    ("Say: how much is the water?", ["¿Cuánto", "cuesta", "el", "agua?"], ["la"], "Agua says el, although it is feminine."),
    ("Say: the bill, please.", ["La", "cuenta,", "por", "favor"], ["el"], "Cuenta is la."),
    ("Say: a table for two.", ["Una", "mesa", "para", "dos"], ["un"], "Mesa is feminine, so una."),
    ("Say: I'd like an orange juice.", ["Quiero", "un", "zumo", "de", "naranja"], ["una"], "Zumo is masculine, so un."),
    ("Say: where is the toilet?", ["¿Dónde", "está", "el", "baño?"], ["es"], "Está, because you ask for a place."),
]


def _spanish(kind: str, concept: str, i: int) -> dict:
    p, words, extra, why = _SPANISH[i % 6]
    return {
        "build_sentence": {"prompt": p, "sentence": words, "extra": extra, "lang": "es", "explain": why, "hints": [f"It starts with **{words[0]}**."]},
        "match_pairs": {"prompt": f"On the café's menu, page {i + 1}: which goes with which?", "pairs": [{"left": "el café", "right": "the coffee"}, {"left": "la leche", "right": "the milk"}, {"left": "el agua", "right": "the water"}, {"left": "la cuenta", "right": "the bill"}], "explain": "Four words and you can order breakfast."},
        "mcq": {"question": ["The waiter says ¿Qué te pongo? What do they want to know?", "The waiter says ¿Algo más? What do they ask?", "You hear Aquí tiene. What just happened?", "The waiter says Son tres euros. What do you do?", "You hear ¿Para tomar aquí? What do they ask?", "The waiter says Enseguida. What does it mean?"][i % 6],
                "options": [{"text": ["What you'd like", "If you want anything else", "They gave you your order", "You pay three euros", "If you're having it here", "Right away"][i % 6], "why": "Yes."},
                            {"text": "Where you are from", "why": "That would be ¿De dónde eres?", "nudge": "They're holding a notepad."}, {"text": "If you are in a hurry", "why": "No.", "nudge": "Think of what happens at a café counter."}], "correct": 0, "explain": "You'll hear it at every counter."},
        "spot_error": {"intro": f"Leo writes down what to say at table {i + 1}. One line has a slip.", "lines": ["Hola, buenos días.", "Quieres un café, por favor.", "Y un vaso de agua.", "La cuenta, por favor."], "error": 1, "explain": "Quieres is you want.", "correction": "Quiero un café, por favor.", "hints": ["Who wants the coffee?"]},
        "scenario": {"scenario": "You're at the counter and you don't eat meat.", "question": "What do you say to order?", "rubric": ["asks for something with quiero", "says sin carne"], "model_answer": "Quiero un bocadillo sin carne, por favor.", "hints": ["Sin means without."]},
    }.get(kind) or {}


_MAKE = {"tides": _tides, "fractions": _fractions, "guitar": _guitar, "spanish": _spanish}
_SAY = {
    "tides": {"idea": "The moon's gravity pulls the sea towards it, so the water heaps up.", "can": "You can say why the sea rises.",
              "title": "The pull you can't see", "body": "Look at the beach again. Nothing pushed the water up. **The moon pulled it.** Water is free to move, so it heaps up where the pull is strongest: on the side that faces the moon. When your beach comes round to that side, the sea is high.",
              "ways": [("Under a blanket", "Pinch a blanket in the middle and lift. It rises where you pull, and slides in from the sides. The sea does the same."), ("Think of a crowd", "Someone famous walks past a fence. Everybody leans that way, and it gets crowded at one end. Nobody was pushed.")],
              "points": ["The moon pulls, the sea follows", "High water is where the pull is strongest"]},
    "fractions": {"idea": "Cut the pieces until they are the same size, then count them.", "can": "You can add two fractions, whatever is on the bottom.",
                  "title": "Pieces that match", "body": "You can't count a half and a quarter together: the pieces are different sizes. So cut the half in two. **Now you have quarters everywhere**, and counting is easy. Cutting never changes how much there is.",
                  "ways": [("Think of coins", "Fifty cents and twenty cents. Change both into tens, and you can just count: seven tens."), ("On a clock", "Half an hour and a quarter of an hour. In minutes that's 30 and 15, so 45.")],
                  "points": ["Same size first, then count", "Cutting doesn't change how much there is"]},
    "guitar": {"idea": "A chord is three notes, each a jump over its neighbour.", "can": "You can build a chord on any note.",
               "title": "Leave one out", "body": "Play a note, jump over its neighbour, play the next, and jump again. **Those three always sound good together.** Every chord round the campfire is made like that. Start on another note and you have another chord.",
               "ways": [("Like stairs", "Go up the stairs two at a time. Three of those steps, and you have a chord."), ("Every other chair", "Three friends sit down with an empty chair between them. Close enough to talk, not squashed.")],
               "points": ["Play one, jump one", "Another start, another chord"]},
    "spanish": {"idea": "Quiero, and then what you want.", "can": "You can order what you like in a café.",
                "title": "Quiero does it all", "body": "You just ordered with one word: **quiero**, I want. Put anything after it. Add *por favor* and you sound friendly. *Quieres* looks nearly the same, but it means *you* want: that's what the waiter says.",
                "ways": [("Point and say", "Point at a cake and say *quiero*. That's already a whole order."), ("By its ending", "-o is me, -es is you. Quiero, quieres. It works for lots of words.")],
                "points": ["Quiero is I want", "Quieres is you want"]},
}


# ---------------------------------------------------------------- the replies


def _find(pattern: str, text: str) -> str:
    m = re.search(pattern, text, re.M)
    return m.group(1).strip() if m else ""


def _which(title: str) -> str:
    return next(k for k, c in COURSES.items() if c is _course(title))


def _offered(prompt: str) -> list[str]:
    return re.findall(r'^\{"kind": "([a-z_]+)"', prompt, re.M)


def _shift(concept: str) -> int:
    return sum(map(ord, concept)) % 3


def _questions(which: str, concept: str, kinds: list[str], at: int, many: int) -> list[dict]:
    out, i = [], 0
    while len(out) < many and i < 40:
        k = kinds[i % len(kinds)]
        q = _MAKE[which](k, concept, at + i)
        if q:
            out.append({"kind": k, **q})
        i += 1
    return out


def _pack(prompt: str, title: str) -> dict:
    which, concept, kinds = _which(title), _find(r"^Write ONE small lesson.* on: (.*)$", prompt), _offered(prompt)
    say, at = _SAY[which], _shift(concept)
    openers = [k for k in ("bars", "predict", "tap_notes", "build_sentence", "number", "mcq", "order_steps") if k in kinds]
    hard = next((k for k in ("scenario", "number", "do_it", "spot_error", "mcq") if k in kinds and k != openers[0]), openers[0])
    rest = [k for k in kinds if k not in ("teach_student",) and k != openers[0]] or kinds
    if which == "guitar":
        rest = ["do_it", "tap_notes", "mcq", "order_steps"]
    if which == "fractions":
        rest = [k for k in ("number", "number_line", "worked_example", "bars", "spot_error") if k in kinds]
    checks = _questions(which, concept, rest, at + 1, 5)
    figure = re.search(r'\{"type": "(plot|scale|parts|table)"', prompt)
    explain = {"title": say["title"], "body": say["body"], "key_points": say["points"], "diagram": None, "from": [1]}
    if figure:
        tool = figure.group(1)
        explain["figure"] = _FIGURES[tool]
        ask, goal = _GOALS[tool]
        checks[0] = {"kind": "explore", "prompt": ask, "figure": _FIGURES[tool], "goal": goal, "explain": "The figure shows the same thing the lesson says, in numbers.", "hints": ["Start from what is pulled the hardest."]}
    if '"starter": "code' in prompt:
        checks[0] = {"kind": "write_code", **_code(title)}
        checks[2] = {"kind": "write_code", **_code(title), "prompt": "Once more from an empty page: write `highWater(mean, range)`, the height of the water at high tide."}
    return {"idea": say["idea"], "can": say["can"], "open": {"kind": openers[0], **_MAKE[which](openers[0], concept, at)}, "explain": explain,
            "ways": [{"title": t, "body": b} for t, b in say["ways"]], "checks": checks, "hard": {"kind": hard, **_MAKE[which](hard, concept, at + 9)}}


def _code(title: str) -> dict:
    return {
        "prompt": "Write `highWater(mean, range)`: the height of the water at high tide. High water is the mean level plus half the range, so `highWater(2, 3)` is `3.5`.",
        "starter": "function highWater(mean, range) {\n  // your code here\n}", "solution": "function highWater(mean, range) {\n  return mean + range / 2;\n}",
        "checks": [{"call": "highWater(2, 3)", "expect": 99 if "faultcheck" in title else 3.5, "label": "the example"}, {"call": "highWater(0, 0)", "expect": 0, "label": "flat water"},
                   {"call": "highWater(3, 1)", "expect": 3.5, "label": "a small tide"}],
        "explain": "Half the range is above the mean level, the other half below it.", "hints": ["How far above the mean does the water get?", "Use `range / 2`."],
    }


_SUM = re.compile(r"(\d+(?:/\d+)?)\s*([+\-−–×x*])\s*(\d+(?:/\d+)?)")


def _sum(text: str) -> tuple[str, str, str, Fraction] | None:
    plain = re.sub(r"\\frac\{(\d+)\}\{(\d+)\}", r"\1/\2", text)
    m = _SUM.search(plain)
    if not m:
        return None
    a, op, b = m.group(1), {"−": "-", "–": "-", "×": "*", "x": "*"}.get(m.group(2), m.group(2)), m.group(3)
    x, y = Fraction(a), Fraction(b)
    return a, op, b, {"+": x + y, "-": x - y, "*": x * y}[op]


SHEET = {"title": "Adding fractions", "questions": [
    {"number": "1", "text": "1/2 + 1/4 =", "written": "3/4", "skill": "adding fractions", "unclear": False},
    {"number": "2", "text": "1/3 + 1/6 =", "written": "2/9", "skill": "adding fractions", "unclear": False},
    {"number": "3", "text": "2/5 + 1/5 =", "written": "", "skill": "adding fractions", "unclear": False},
    {"number": "4", "text": "1/2 + 1/3 =", "written": "", "skill": "adding fractions", "unclear": False},
    {"number": "5", "text": "3/4 + 1/8 =", "written": "", "skill": "adding fractions", "unclear": False},
    {"number": "6", "text": "Explain why you can't just add the bottoms.", "written": "", "skill": "adding fractions", "unclear": False},
]}


def _help(prompt: str) -> dict:
    q = prompt.split("<untrusted_content>\n", 1)[1].split("\n</untrusted_content>")[0]
    got = _sum(q)
    if got is None:
        return {"question": q, "how": "words", "first": "Draw two bars and look at the size of the pieces.", "hints": ["What does the bottom number tell you about a piece?", "What would happen to the size if you added the bottoms?"], "wrong": [],
                "answer": "The bottom number says how big a piece is. Adding the bottoms would change the size, not the number of pieces.", "points": ["the bottom number says how big the pieces are", "adding doesn't change the size of the pieces"],
                "show": ["The bottom number says how many pieces make a whole, so how big one is.", "When you add, you get more pieces. They don't get smaller."],
                "similar": {"question": "Why can you add the tops when the bottoms are the same?", "answer": "Because the pieces are the same size, so you can count them.", "points": ["the pieces are the same size", "you count the pieces"]}}
    a, op, b, x = got
    fa, fb = Fraction(a), Fraction(b)
    m = (fa + fb).denominator if fa.denominator == fb.denominator else max(fa.denominator, fb.denominator) if max(fa.denominator, fb.denominator) % min(fa.denominator, fb.denominator) == 0 else fa.denominator * fb.denominator
    if fa.denominator == fb.denominator:
        m = fa.denominator
    bad = _wrong(fa, fb, a if "/" in a else f"{a}/1", b if "/" in b else f"{b}/1", op == "-")
    return {"question": q, "how": "number", "first": f"Picture one bar, cut into {m} pieces.", "hints": ["Are the pieces the same size?", f"Try cutting everything into {m}."],
            "wrong": [bad] if Fraction(bad["answer"]) != x else [], "answer": str(x), "calc": f"{a} {op} {b}", "unit": "",
            "show": [f"Cut both into pieces of the same size: {m} in a whole.", f"{a} is {int(fa * m)}/{m}, and {b} is {int(fb * m)}/{m}.", f"Now count: {int(x * m)}/{m}."] if op != "*" else [f"Times the tops, times the bottoms: {x}."],
            "similar": {"question": "1/4 + 1/3 =", "answer": "7/12", "calc": "1/4 + 1/3", "unit": ""}}


def _marks(text: str) -> tuple[str, list[int], str]:
    low = text.lower()
    if "GOOD" in text or "pull" in low or "same size" in low or "sin carne" in low:
        return "correct", [0, 1, 2, 3, 4, 5, 6], "You have the heart of it: what does the pulling, and what follows."
    if "HALF" in text:
        return "partial", [0], "You have the first part. And what happens to the water because of it?"
    if "MISC" in text or "push" in low:
        return "wrong", [], "Which of the two is doing the pulling?"
    return "wrong", [], "Start with what you can see. What is there that could move all that water?"


def reply(system: str, messages: list, text_of) -> str | None:
    """The teacher's answer, or None when this isn't Study asking."""
    users = [text_of(m.get("content")) for m in messages if m.get("role") == "user"]
    prompt = users[0][0] if users else ""
    if "This is a photo of schoolwork." in prompt or "This is a photo of schoolwork." in system:
        time.sleep(1)
        return json.dumps(SHEET)
    if "Write out all the text in this picture" in prompt or "Write out all the text in this picture" in system:
        return "Tides\n\nThe moon pulls on the sea. High water comes about every twelve hours."
    if "teacher inside Promptly's Study app" not in system:
        return None
    last = users[-1][0] if users else ""
    title = _find(r"^Subject: (.*)$", prompt)
    if "failcheck" in title:
        return "Sure! Here is a lovely course for you."
    if '"reply": "' in system and '"resolved"' not in system:
        return json.dumps(_ask(last))
    if '"suitable": true' in prompt:
        return json.dumps(_plan(prompt, title, system))
    if "Plan the next chapter" in prompt:
        c = _course(title)
        last = c["later"][1][0] in prompt.split("Plan the next chapter")[1].split("\n")[0]
        return json.dumps({"steps": [{**s, "title": f"{s['title']}, by yourself"} if last else s for s in c["more"]]})
    if '"ways": [{"title"' in prompt:
        return "I'd rather tell you a story." if "plaincheck" in title else json.dumps(_pack(prompt, title))
    if '{"checks": [four questions]}' in prompt:
        which, concept = _which(title), _find(r"^Write four new questions on something they have learned: (.*)$", prompt)
        return json.dumps({"checks": _questions(which, concept, _offered(prompt), len(re.findall(r"^- ", prompt, re.M)), 4)})
    if '"changes": [{"add"' in prompt:
        return json.dumps(_change(prompt))
    if "what they believe" in prompt or "That is what they believe" in prompt:
        return json.dumps({"body": "You looked at the right two things. Now picture it: if that were so, what would you see happen? Not that. **Cut it down to one piece and try again**, and it falls into place."})
    if '"learner_right"' in prompt:
        said = prompt.split("<learner>")[1]
        fair = "GOOD" in said or "really" in said
        return json.dumps({"working": "Done again from nothing.", "answer": "", "learner_right": fair, "say": "You're right. I had that wrong, and it doesn't count." if fair else "I worked it out again from the start, and I get the same. Look at the size of the pieces."})
    if '"real": true' in prompt:
        return json.dumps(_sheet_grade(prompt))
    if '"questions": [{"id": "q1"' in prompt:
        return json.dumps(_sheet_check(prompt))
    if '"similar": {"question"' in prompt:
        return json.dumps(_help(prompt))
    if '{"next": [{"title"' in prompt:
        return json.dumps({"next": [{"title": "Ocean currents", "why": "They move the same water the tides lift."}, {"title": "Reading a nautical chart", "why": "It puts what you know about tides to work."}]})
    if '"rubric": [{"point"' in prompt:
        n = max(1, len(re.findall(r"^\d+\. ", prompt.split("Reply in exactly this shape:")[0], re.M)))
        points = ["Says the moon's gravity pulls the sea towards it", "Uses that to say when the water will be high", "Leaves a margin for what the coast does to it", "Says when to be back"]
        return json.dumps({"task": "You're taking a small boat out tomorrow from a harbour that dries at low water. **Plan the day around the tide**: say when you would leave and be back, and why the water will be where you say it is.",
                           "rubric": [{"point": p, "concept": (i % n) + 1} for i, p in enumerate(points)],
                           "model_answer": "The moon's gravity pulls the sea towards it, so high water comes as the harbour passes under a bulge. Leave on the rising tide and be back before it has fallen far, with an hour in hand because bays and channels shift the times.", "sources": [1]})
    if '"met" lists the positions' in prompt:
        text = prompt.split("<learner_answer>")[1].split("</learner_answer>")[0]
        if "take your time" in text.lower():
            time.sleep(28)  # longer than one request of the page waits
        outcome, met, say = _marks(text)
        return json.dumps({"outcome": outcome, "met": met, "feedback": say, "reveal": "" if outcome == "correct" else "The moon's gravity pulls the sea towards it, and the water heaps up there.",
                           "misconception": {"label": MISC, "detail": "Has the cause and the effect the wrong way round."} if "MISC" in text or "push" in text.lower() else None})
    if "one sentence TO the learner" in prompt:
        other = {"guitar": ("Press close to the fret", "Close behind the fret a string rings with hardly any strength.", "Some notes were buzzing, so we'll look at where the finger goes first."),
                 "spanish": ("Tell quiero from quieres", "Quiero is I want; quieres is you want.", "Those two keep swapping places, so we'll sort them out first.")}.get(_which(title))
        if other:
            return json.dumps({"title": other[0], "summary": other[1], "objectives": ["can tell the two apart"], "nature": "principle", "reason": other[2]})
        if _which(title) == "fractions":
            return json.dumps({"title": "Cut a piece in half", "summary": "Cutting every piece in two gives twice as many pieces, and just as much.", "objectives": ["can cut pieces smaller", "can say it is just as much"], "nature": "procedure",
                               "reason": "Cutting pieces smaller is the bit that wobbles, so we'll do that first."})
        return json.dumps({"title": "Tell a pull from a push", "summary": "A bigger mass pulls a smaller one towards it; the pull is never a push.", "objectives": ["can say which way a pull goes", "can tell a pull from a push"], "nature": "principle",
                           "reason": "Your answers had the sea pushing the moon, so we'll sort out which way gravity pulls first."})
    if "Stay in character as the student" in prompt:
        said = prompt.split("<conversation>")[1].split("</conversation>")[0]
        line = [ln for ln in said.splitlines() if ln.startswith("TEACHER:")][-1]
        ok = "GOOD" in line or "pull" in line.lower()
        return json.dumps({"reply": "Oh! So the moon pulls the water towards it, and that makes the bulge. I had it backwards." if ok else "But the sea is so heavy. How can it not be pushing?", "resolved": ok})
    return "{}"


def _ask(asked: str) -> dict:
    low = asked.lower()
    do = "easier" if "too fast" in low or "lost" in low else "harder" if "boring" in low or "too easy" in low else "plan" if "more about" in low else None
    say = {"easier": "Let's slow down, then. I can take the next step in smaller pieces.", "harder": "Fair. There's a harder one waiting, if you want it.", "plan": "Good idea. I can put more of that in your plan."}.get(
        do or "", "Good question. Look at **what stays the same** when you do that, and what changes. What does that tell you about the first step?")
    return {"reply": say, "do": do, "wish": asked.strip()[-80:] if do == "plan" else ""}


def _plan(prompt: str, title: str, system: str) -> dict:
    if "slowcheck" in title:
        time.sleep(8)
    if "kidcheck" in title and "The learner is an adult" not in system:
        return {"suitable": False, "why_not": "This one isn't a good fit for this age. Is there something else you'd like to learn?"}
    c = _course(title)
    code = "codecheck" in title or "faultcheck" in title
    steps = [{**s, "tool": _TOOLS.get(i, "none") if "figcheck" in title else "code" if code and i == 1 else "none"} for i, s in enumerate(c["first"][1], start=1)]
    return {"suitable": True, "why_not": "", "title": c["title"], "by_the_end": c["end"], "first": {"title": c["first"][0], "steps": steps},
            "later": [{"title": t, "about": a} for t, a in c["later"]], "programming_language": "javascript" if code else None}


def _change(prompt: str) -> dict:
    wish = prompt.split("<learner>\n")[1].split("\n</learner>")[0]
    keys = re.findall(r"\b(s\d+)\b", prompt.split("The plan now:")[1].split("The learner asks")[0])
    if "weather" in wish.lower():
        return {"say": "That's for another day. This plan stays as it is.", "remember": "", "changes": []}
    if "blues" in wish.lower():
        add = [("The 12-bar blues", "Twelve bars, three chords."), ("The blues scale", "Five notes that fit everywhere.")]
    else:
        add = [("Try it on a real beach", "Look up tomorrow's tide and go and see."), ("Make a tide in a bowl", "Water, a bowl and a gentle tilt.")]
    return {"say": f"Took out the last one and added {add[0][0][0].lower()}{add[0][0][1:]} and {add[1][0][0].lower()}{add[1][0][1:]}.", "remember": wish[:60],
            "changes": [*({"add": {"title": t, "idea": i, "nature": "principle"}, "after": keys[-1] if keys else None} for t, i in add), *([{"remove": keys[-1]}] if len(keys) > 1 else [])]}


def _sheet_grade(prompt: str) -> dict:
    said = prompt.split("<learner>\n")[1].split("\n</learner>")[0]
    if len(said.split()) < 3 or "tell me" in said.lower() or "the answer" in said.lower():
        return {"real": False, "outcome": "wrong", "met": [], "feedback": "What do you think the bottom number tells you?", "reveal": "", "misconception": None}
    outcome, met, _ = _marks(said)
    return {"real": True, "outcome": outcome, "met": met[:2], "feedback": "Yes: the pieces have to be the same size before you can count them." if outcome == "correct" else "You're looking at the right numbers. What does the bottom one say about a piece?", "reveal": "", "misconception": None}


def _sheet_check(prompt: str) -> dict:
    out = []
    for m in re.finditer(r"^(q\d+):\n<untrusted_content>\n(.*?)\n</untrusted_content>\nThey wrote:\n<learner>\n(.*?)\n</learner>", prompt, re.M | re.S):
        key, q, w = m.groups()
        got = _sum(q)
        if got is None:
            out.append({"id": key, "how": "words", "answer": "", "right": "same size" in w, "say": "Say a little more about the size of the pieces."})
            continue
        a, op, b, x = got
        try:
            right = Fraction(w.strip()) == x
        except (ValueError, ZeroDivisionError):
            right = False
        out.append({"id": key, "how": "number", "calc": f"{a} {op} {b}", "answer": str(x), "unit": "", "right": right, "say": "That's right." if right else "Look at the size of the pieces again."})
    return {"questions": out}
