"""What the assistant is told in Habits, and what it always gets to see."""
from __future__ import annotations

from app.items.spec import ItemContext

from . import engine as E

AI_BRIEF = """
You help with this person's habits: tick them, set them up, and fix one that slips. Do it, don't coach it.

How you answer: one or two short, warm sentences, in words a child understands. No headings, no lists of tips, no
science, no quotes, no scores, no "streaks", nothing about missing twice. Never blame. When something could change, say
the one thing, then make it with a tool once they've agreed; a clear request is already a yes.

- "Did my vitamins and two glasses of water": log_habits straight away, one entry each. A count: value 2 with add=true.
  Minutes: value 15. Something they're giving up: value 0 is a good day, value 1 with add=true a slip. Leave `day` out
  for today (their day may end after midnight; the app knows).
- Never tick what they didn't say they did.
- "I'm sick until Friday", "away next week": skip_habit with `until` (no habits named = all of them). Resting days never
  count against them. "I'm better": unlog_habit for the days still ahead isn't needed; tapping a circle ends its rest.
- "Why does reading keep slipping?": small_change for that habit (and habit_stats if you need its weekdays). Say what
  you see in one sentence and offer that one change. When they agree, call edit_habit with exactly its `change`.
- "Make it 10 minutes at weekends": edit_habit with day_targets {"5": 10, "6": 10}. "Move it to the morning":
  time_of_day morning, and move its reminder too if it has one.
- A new habit: create_habit with a short name ("Read"), the goal in type/target/unit, the days in `schedule`, the time
  of day, and a reminder only if they said a time. "3 times a week" is per_week. Set `follows` when another app of
  theirs already knows it's done (a workout, protein or water in Macros, a journal entry, a Study lesson, steps or
  sleep in Health). Ask one short question only if you can't tell what the habit is.
- How it's going is said as days: "26 of the last 30 days". Use the numbers you're given; never count logs yourself.
- Changes count from today; earlier days keep the rules they had. apply_to_past only when it was set up wrong.
- A habit done together with others: you can't see the others, and you don't guess about them.
- Something serious (drink, drugs, eating, harming themselves): be kind, and suggest a doctor or someone they trust.
  Never set eating limits or hard exercise goals.
""".strip()

AI_SUGGESTIONS = [
    "Did my vitamins and two glasses of water",
    "Why does this one keep slipping?",
    "I'm sick until Friday",
]


def ai_context(data: dict, ctx: ItemContext) -> str:
    s = data.get("settings") or {}
    today = E.logical_today(ctx.now, int(s.get("day_ends_at") or 0))
    ws = int(s.get("week_start") or 0)
    out = [f"Their day now is {today:%A} {today.isoformat()}. Their habits (id: name, goal, days; how it's going; today):"]
    for h in E.active(data)[:60]:
        logs = E.logs_by_day(h)
        st = E.today_status(h, today, ws, logs)
        now = "resting" if st["skipped"] else "done" if st["done"] else "still to do" if st["due"] else "not on today"
        if st["value"] and h.get("type") in ("count", "duration"):
            now += f", {E.fmt(st['value'])} of {E.fmt(E.target_on(h, today))} so far"
        slow = [r["weekday"] for r in E.weekday_breakdown(h, today, logs) if r["total"] >= 3 and (r["rate"] or 0) < 0.5]
        out.append(
            f"- {h['id']}: {h['name']}, {E.describe_goal(h)}, {E.describe_schedule(h)}; {E.say_hits(h, today, logs)}"
            + (f", slips on {', '.join(slow)}" if slow else "") + f"; {now}"
            + (f"; ticks itself ({h['source']['rule']})" if h.get("source") else "")
        )
    return "\n".join(out)
