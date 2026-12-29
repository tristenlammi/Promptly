"""Journal — a private, calm writing app with moods, prompts and templates,
insights and a reflection partner. Replaces Day One, Journey and Reflectly."""
from __future__ import annotations

from app.items.spec import ItemContext, ItemSpec

from .actions import ACTIONS
from .brief import AI_BRIEF, AI_SUGGESTIONS
from .logic import archive, reminders, to_text
from .models import JournalData, builtin_templates
from .routes import router


def template(ctx: ItemContext) -> dict:
    return {"entries": [], "templates": builtin_templates(), "settings": {}}


SPEC = ItemSpec(
    kind="journal",
    name="Journal",
    tagline="A quiet place to write.",
    description="Write about your day, say how you feel, and look back a year later. When the page stays empty there's a question to start with. It's only yours: search and your other chats see that you wrote, not what.",
    category="Habits & journal",
    icon="book-open",
    color="#B5835A",
    suffix=".journal",
    model=JournalData,
    template=template,
    to_text=to_text,
    actions=ACTIONS,
    ai_brief=AI_BRIEF,
    ai_suggestions=AI_SUGGESTIONS,
    reads=("habits", "health"),
    reminders=reminders,
    # The 8 MB default (~5 years of daily 1,500-character entries); past 75%
    # the shell offers "Archive older data" → ``archive``.
    archive=archive,
    # Normal chats get the outline (to_text) and the chat-visible actions,
    # never the raw JSON with every entry's text.
    chat_raw=False,
    # GET /api/items/k/journal/{id}/day — that day's events and photos.
    router=router,
    replaces="Instead of Day One, Journey or Reflectly",
    highlights=[
        "Nothing on the screen but your words",
        "How you felt, in two taps",
        "Ways to start: three good things, a look back at the week",
        "On this day, and a calendar of how you were",
        "The day's photos and plans, added with a tap",
        "A reminder only on days you haven't written",
    ],
)
