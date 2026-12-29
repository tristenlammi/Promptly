"""Which line picture a habit has, for what draws circles outside the web app
(the Android widget). The same as ``pictures.tsx``; ``tests/habits_pictures_fixtures.json``
holds the two together.
"""
from __future__ import annotations

import re

FROM_EMOJI = {
    "💧": "glass-water", "🚰": "glass-water", "🥤": "glass-water", "🫗": "glass-water", "🏃": "footprints", "🚶": "footprints", "👟": "footprints",
    "🥾": "footprints", "🧘": "person-standing", "📚": "book-open", "📖": "book-open", "📕": "book-open", "✍": "notebook-pen", "📝": "notebook-pen",
    "📓": "notebook-pen", "📔": "notebook-pen", "🥗": "salad", "🥦": "salad", "🥬": "salad", "🥕": "carrot", "🍎": "apple", "🍏": "apple", "🍌": "apple",
    "🍓": "apple", "🍽": "utensils", "🍳": "utensils", "💪": "dumbbell", "🏋": "dumbbell", "🛏": "bed", "😴": "moon", "🌙": "moon", "💤": "moon", "🦷": "brush",
    "🪥": "brush", "🧹": "brush", "🧽": "brush", "🧠": "brain", "🎯": "target", "🗣": "languages", "🎸": "guitar", "🎹": "music", "🎵": "music", "🎶": "music",
    "🎤": "music", "🎻": "music", "🎨": "palette", "🌱": "sprout", "🪴": "sprout", "🌿": "leaf", "🌸": "flower", "🌻": "flower", "☀": "sun", "🌞": "sun",
    "🌅": "sun", "🙏": "hand-heart", "🤲": "hand-heart", "💊": "pill", "📵": "smartphone", "📱": "smartphone", "🚭": "cigarette-off", "🍷": "wine-off",
    "🍺": "wine-off", "🍸": "wine-off", "☕": "coffee", "🍵": "coffee", "💰": "piggy-bank", "💵": "piggy-bank", "🐷": "piggy-bank", "📞": "phone",
    "☎": "phone", "❤": "heart", "💕": "heart", "🫀": "heart-pulse", "🐕": "dog", "🐶": "dog", "🦮": "dog", "🚴": "bike", "🚲": "bike", "🏊": "waves",
    "🌊": "waves", "🧴": "droplets", "🚿": "shower-head", "🛁": "bath", "⏰": "alarm-clock", "⏱": "timer", "🏠": "house", "🧺": "washing-machine",
    "🗑": "trash", "🛒": "shopping-basket", "💻": "briefcase", "💼": "briefcase", "🎓": "graduation-cap", "✏": "pencil", "🖊": "pencil", "👪": "users",
    "👨‍👩‍👧": "users", "📺": "tv", "😊": "smile", "🙂": "smile", "✨": "sparkles", "🌬": "wind",
}

# The first that fits wins, so what is said more exactly stands first.
FROM_WORDS = [
    (re.compile(words, re.ASCII), picture)
    for words, picture in (
        (r"\b(vitamins?|tablets?|pills?|medicine|medication|supplements?|creatine)\b", "pill"),
        (r"\b(plants?|garden(ing)?|weed(ing)?)\b", "sprout"),
        (r"\b(water|hydrate)\b", "glass-water"),
        (r"\b(dog|puppy)\b", "dog"),
        (r"\b(gym|work ?outs?|weights|lift(ing)?|push-?ups?|sit-?ups?|squats?|exercise|training|strength)\b", "dumbbell"),
        (r"\b(cycl(e|ing)|bike|ride)\b", "bike"),
        (r"\b(swim(ming)?|pool)\b", "waves"),
        (r"\b(walks?|walking|run(ning)?|jog(ging)?|steps?|hike|hiking)\b", "footprints"),
        (r"\b(stretch(ing|es)?|yoga|pilates|posture)\b", "person-standing"),
        (r"\b(breath(e|ing)?|meditat(e|ion|ing)|mindful(ness)?|calm)\b", "wind"),
        (r"\b(journal(ling|ing)?|diary|gratitude|write|writing)\b", "notebook-pen"),
        (r"\b(phone|screens?|scroll(ing)?|social media|instagram|tiktok)\b(?!.*\b(mum|dad|nan|gran|friend|family)\b)", "smartphone"),
        (r"\b(ring|call|text|message)\b|\b(mum|mom|dad|gran(ny)?|nana?|grandad)\b", "phone"),
        (r"\b(read(ing)?|books?|pages?|chapters?)\b", "book-open"),
        (r"\b(spanish|french|german|italian|japanese|korean|chinese|mandarin|portuguese|dutch|arabic|hindi|welsh|language|duolingo|vocab(ulary)?)\b", "languages"),
        (r"\b(study|studying|homework|revise|revision|lesson|learn(ing)?|maths?|course)\b", "graduation-cap"),
        (r"\b(guitar|ukulele|bass)\b", "guitar"),
        (r"\b(piano|violin|sing(ing)?|drums?|instrument|music|practi[sc]e)\b", "music"),
        (r"\b(draw(ing)?|paint(ing)?|sketch(ing)?|art|knit(ting)?|craft)\b", "palette"),
        (r"\b(teeth|tooth|floss(ing)?|brush)\b", "brush"),
        (r"\b(shower)\b", "shower-head"),
        (r"\b(bath)\b", "bath"),
        (r"\b(skin ?care|moisturi[sz]er?|sunscreen|sun cream|face wash)\b", "droplets"),
        (r"\b(make (my|the) bed)\b", "bed"),
        (r"\b(wake|get up|alarm)\b", "alarm-clock"),
        (r"\b(sleep|bed(time)?|lights? out|nap)\b", "moon"),
        (r"\b(vegetables?|veg(gies)?|salad|greens)\b", "salad"),
        (r"\b(fruit|snacks?|sugar|sweets|chocolate|soda|soft drinks?)\b", "apple"),
        (r"\b(protein|eat(ing)?|cook(ing)?|breakfast|lunch|dinner|meals?|calories|take ?away)\b", "utensils"),
        (r"\b(coffee|caffeine|tea)\b", "coffee"),
        (r"\b(smok(e|ing)|cigarettes?|vap(e|ing))\b", "cigarette-off"),
        (r"\b(alcohol|wine|beer|drinking|booze)\b", "wine-off"),
        (r"\b(laundry|washing)\b", "washing-machine"),
        (r"\b(bins?|rubbish|trash)\b", "trash"),
        (r"\b(tidy|clean(ing)?|dishes|hoover|vacuum|sweep|declutter|kitchen|house)\b", "house"),
        (r"\b(shopping|groceries)\b", "shopping-basket"),
        (r"\b(save|saving|money|budget|spend(ing)?)\b", "piggy-bank"),
        (r"\b(tv|telly|netflix)\b", "tv"),
        (r"\b(pray(er)?|church|kind(ness)?|volunteer)\b", "hand-heart"),
        (r"\b(family|kids|children|friends?)\b", "users"),
        (r"\b(date night|partner|wife|husband)\b", "calendar-heart"),
        (r"\b(work|inbox|email|code|coding|desk)\b", "briefcase"),
        (r"\b(outside|fresh air|nature)\b", "leaf"),
        (r"\b(sunlight|morning light)\b", "sun"),
        (r"\b(blood pressure|heart|cardio|physio)\b", "heart-pulse"),
        (r"\b(smile|laugh|thank)\b", "smile"),
    )
]
_SAYS_NOTHING = re.compile("[\U0001F3FB-\U0001F3FF]|\uFE0F|\u200D[\u2640\u2642]")


def picture_of(h: dict, known: tuple[str, ...]) -> str:
    """The picture's name, or "" when the habit's own emoji is drawn."""
    if h.get("icon") in known:
        return h["icon"]
    if h.get("emoji"):
        return FROM_EMOJI.get(_SAYS_NOTHING.sub("", h["emoji"]), "")
    name = str(h.get("name") or "").lower()
    return next((picture for words, picture in FROM_WORDS if words.search(name)), "sparkles")
