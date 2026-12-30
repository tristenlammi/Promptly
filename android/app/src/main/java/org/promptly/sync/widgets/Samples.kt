package org.promptly.sync.widgets

import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * Made-up notes, events and tasks for the widget picker's previews (Android
 * 15+). Never anyone's own: the picker is seen before a phone is linked,
 * and by anyone holding it.
 */
object Samples {
    const val LIST_ID = "sample-shopping"

    fun now(): Long = System.currentTimeMillis()

    private fun item(id: String, text: String, checked: Boolean = false) = NoteItemRow(id, text, checked, indent = false)

    private val shopping = NoteCard(
        id = LIST_ID, kind = "list", title = "Shopping", color = "sand", pinned = true,
        items = listOf(item("a", "Eggs"), item("b", "Oat milk"), item("c", "Bread"), item("d", "Coffee beans"), item("e", "Lemons", checked = true)),
        left = 4, total = 5,
    )
    private val cards = listOf(
        shopping,
        NoteCard(id = "s2", title = "Gate code", color = "mint", text = "4471, then the side door.\nKey under the blue pot."),
        NoteCard(id = "s3", title = "Song idea", color = "dusk", voice = true, text = "Chorus in G — hum it first, then the words."),
        NoteCard(id = "s4", title = "Holiday packing", color = "fog", image = true, text = "Passports, chargers, the good sunhat."),
        NoteCard(id = "s5", title = "Book list", text = "The Overstory, Piranesi, A Gentleman in Moscow"),
    )

    fun notes(): WidgetState = WidgetState(
        snapshot = Snapshot(now(), null, null, null, null, NotesSection("", cards, listOf(shopping))),
        loaded = true,
    )

    fun calendarAndTasks(zone: ZoneId = ZoneId.systemDefault()): WidgetState {
        val today = LocalDate.now(zone)
        fun at(day: LocalDate, h: Int, m: Int = 0) = ZonedDateTime.of(day, LocalTime.of(h, m), zone).toInstant().toString()
        val nowHour = ZonedDateTime.now(zone).hour.coerceIn(6, 19)
        val cal = CalendarSection(
            "", today.toString(), 7, listOf(CalendarInfo("s", "Personal", "#3B7DD8", false), CalendarInfo("w", "Family", "#22AA55", false)),
            listOf(
                Occurrence("1", "1", at(today, nowHour + 1), at(today, nowHour + 2), false, "Dentist", "12 High St", "#3B7DD8", "s"),
                Occurrence("2", "2", at(today, nowHour + 3, 30), at(today, nowHour + 4), false, "Pick up Sam", "", "#22AA55", "w"),
                Occurrence("3", "3", today.plusDays(1).toString(), today.plusDays(1).toString(), true, "Mum's birthday", "", "#22AA55", "w"),
                Occurrence("4", "4", at(today.plusDays(2), 9), at(today.plusDays(2), 10), false, "Team standup", "", "#3B7DD8", "s"),
            ),
        )
        val tasks = TasksSection(
            "", "sample", listOf(TaskList("inbox", "Inbox", null), TaskList("home", "Home", "#E2725B")),
            listOf(
                TaskItem("t1", "Pay the water bill", today.minusDays(1).toString(), null, 0, "home", false),
                TaskItem("t2", "Book the car service", today.toString(), null, 0, "inbox", false),
                TaskItem("t3", "Water the plants", today.toString(), null, 0, "home", true),
                TaskItem("t4", "Call Alex back", today.toString(), "17:30", 0, "inbox", false),
            ),
        )
        return WidgetState(snapshot = Snapshot(now(), zone.id, cal, tasks, null), loaded = true)
    }

    /** Made-up timers and alarms for the Clock widgets' previews. */
    fun clock(now: Long): org.promptly.sync.clock.ClockState {
        val week = java.time.DayOfWeek.entries.toSet() - setOf(java.time.DayOfWeek.SATURDAY, java.time.DayOfWeek.SUNDAY)
        return org.promptly.sync.clock.ClockState(
            timers = listOf(
                org.promptly.sync.clock.ClockTimer("t1", "Pasta", 9 * 60_000L, now + 6 * 60_000 + 41_000),
                org.promptly.sync.clock.ClockTimer("t2", "Laundry", 45 * 60_000L, now + 31 * 60_000 + 8_000),
            ),
            alarms = listOf(
                org.promptly.sync.clock.ClockAlarm("a1", "", 6, 30, week),
                org.promptly.sync.clock.ClockAlarm("a2", "Swimming", 7, 15, setOf(java.time.DayOfWeek.SATURDAY)),
                org.promptly.sync.clock.ClockAlarm("a3", "Bins out", 19, 0, setOf(java.time.DayOfWeek.TUESDAY), on = false),
            ),
        )
    }

    /** A made-up week of weather, from today: a warm day, a storm in the afternoon, then showers and sun. */
    fun weather(zone: ZoneId = ZoneId.systemDefault(), fetchedAt: Long = now()): org.json.JSONObject {
        val today = LocalDate.now(zone)
        val skies = listOf(1, 95, 61, 80, 3, 0, 2)
        val highs = listOf(29, 31, 24, 23, 25, 28, 30)
        val lows = listOf(19, 21, 18, 16, 15, 17, 19)
        val temp = org.json.JSONArray()
        val code = org.json.JSONArray()
        val rain = org.json.JSONArray()
        for (d in 0 until 7) for (h in 0 until 24) {
            val warm = kotlin.math.sin((h - 8) / 24.0 * 2 * Math.PI) / 2 + 0.5
            temp.put(lows[d] + (highs[d] - lows[d]) * warm)
            val wet = skies[d] >= 51 && h in 13..18
            code.put(if (wet) skies[d] else if (h in 9..12) 2 else if (skies[d] == 3) 3 else if (h % 5 == 0) 2 else skies[d].takeIf { it < 3 } ?: 1)
            rain.put(if (wet) 70 else 5)
        }
        val days = org.json.JSONArray()
        for (d in 0 until 7) days.put(
            org.json.JSONObject().put("date", today.plusDays(d.toLong()).toString()).put("code", skies[d]).put("high", highs[d]).put("low", lows[d]).put("rain", if (skies[d] >= 51) 70 else 5)
                .put("rise", "${today.plusDays(d.toLong())}T05:12").put("set", "${today.plusDays(d.toLong())}T18:44"),
        )
        return org.json.JSONObject().put("state", "ok").put("at", java.time.Instant.ofEpochMilli(fetchedAt).atZone(zone).toOffsetDateTime().toString()).put("offset", zone.rules.getOffset(java.time.Instant.now()).totalSeconds)
            .put("hours", org.json.JSONObject().put("from", "${today}T00:00").put("temp", temp).put("code", code).put("rain", rain)).put("days", days)
    }

    /** Made-up numbers for the at-a-glance widgets' previews. */
    /** Habits, the month, meals and a budget, on days around today. */
    private fun apps(j: org.json.JSONObject) {
        val t = LocalDate.now()
        fun habit(id: String, name: String, icon: String, color: String, done: Boolean, said: String, type: String = "yes_no", target: Int = 1, value: Int = if (done) 1 else 0) =
            """{"id": "$id", "name": "$name", "icon": "$icon", "color": "$color", "type": "$type", "target": $target, "value": $value, "done": $done, "said": "$said"}"""
        j.put("habits", org.json.JSONObject("""{"state": "ok", "file_id": "f", "day": "$t", "url": "/apps/habits/f", "left": 3, "habits": [
            ${habit("a", "Read", "book-open", "#5B79CC", true, "24 of the last 30 days")}, ${habit("b", "Water", "glass-water", "#4B8FC4", false, "26 of the last 30 days", "count", 8, 5)}, ${habit("c", "Walk", "footprints", "#5A9E57", false, "18 of the last 30 days")},
            ${habit("d", "Stretch", "person-standing", "#9A74C4", false, "3 of 5 days")}, ${habit("e", "Piano", "music", "#C9694F", true, "12 times in 30 days")}]}"""))
        val days = org.json.JSONObject()
        val colors = listOf("#4F7FE0", "#23A85A", "#D97757", "#9B6BD3")
        for (i in -25..30) if (i % 3 == 0 || i % 7 == 2) days.put(t.plusDays(i.toLong()).toString(), org.json.JSONArray(colors.shuffled(java.util.Random(i.toLong())).take(1 + Math.floorMod(i, 3))))
        j.put("month", org.json.JSONObject().put("today", "$t").put("days", days).put("next", org.json.JSONArray("""[
            {"day": "$t", "time": "3:15 pm", "title": "School pick-up", "color": "#4F7FE0", "url": "/calendar"}, {"day": "$t", "time": "5:00 pm", "title": "Swimming", "color": "#23A85A", "url": "/calendar"},
            {"day": "${t.plusDays(1)}", "time": null, "title": "Mum's birthday", "color": "#D97757", "url": "/calendar"}, {"day": "${t.plusDays(3)}", "time": "9:00 am", "title": "Car service", "color": "#9B6BD3", "url": "/calendar"}]""")))
        val dishes = listOf("Chicken tacos", "Lentil soup", "Pasta al limone", null, "Homemade pizza", "Salmon and greens", "Roast")
        val week = dishes.mapIndexed { i, d ->
            val meals = org.json.JSONArray()
            if (d != null) meals.put(org.json.JSONObject().put("slot", "dinner").put("title", d))
            org.json.JSONObject().put("day", t.plusDays(i.toLong()).toString()).put("meals", meals)
        }
        j.put("suggestions", org.json.JSONObject("""{"state": "ok", "day": "$t", "more": 0, "items": [
            {"id": "s1", "kind": "event", "title": "Dinner at Kate's", "day": "${t.plusDays(1)}", "end": "${t.plusDays(1)}", "time": "19:00", "note": "", "from": "Kate", "about": "mail", "url": "/mail"},
            {"id": "s2", "kind": "task", "title": "Pay the water bill", "day": "${t.plusDays(3)}", "end": "${t.plusDays(3)}", "time": "", "note": "${'$'}84.20", "from": "City Water", "about": "mail", "url": "/mail"},
            {"id": "s3", "kind": "task", "title": "Get something for Sam", "day": "${t.plusDays(5)}", "end": "${t.plusDays(5)}", "time": "", "note": "", "from": "Sam", "about": "birthday", "url": "/apps"},
            {"id": "s4", "kind": "event", "title": "Weekend at the lake house", "day": "${t.plusDays(10)}", "end": "${t.plusDays(12)}", "time": "", "note": "", "from": "Leo", "about": "mail", "url": "/mail"},
            {"id": "s5", "kind": "event", "title": "Parents' evening", "day": "${t.plusDays(12)}", "end": "${t.plusDays(12)}", "time": "18:30", "note": "", "from": "School office", "about": "mail", "url": "/mail"},
            {"id": "s6", "kind": "task", "title": "Renew the library card", "day": "${t.plusDays(15)}", "end": "${t.plusDays(15)}", "time": "", "note": "", "from": "Library", "about": "mail", "url": "/mail"},
            {"id": "s7", "kind": "event", "title": "Car service", "day": "${t.plusDays(16)}", "end": "${t.plusDays(16)}", "time": "09:00", "note": "", "from": "Hill Motors", "about": "mail", "url": "/mail"}]}"""))
        j.put("meals", org.json.JSONObject().put("state", "ok").put("url", "/apps/mealplan/f?tab=plan").put("days", org.json.JSONArray(week)))
        j.put("budget", org.json.JSONObject("""{"state": "ok", "ok": true, "url": "/apps/budget/f", "label": "Free to spend", "free": "${'$'}1,141", "left": "${'$'}1,141", "over": false, "late": false,
            "a_day": "${'$'}127", "payday": "${t.plusDays(9)}", "gone": 5, "length": 14, "days_left": 9, "spent": "${'$'}561.65", "bills": [{"name": "Internet", "date": "${t.plusDays(1)}", "amount": "${'$'}79.00"}, {"name": "Car insurance", "date": "${t.plusDays(4)}", "amount": "${'$'}112.40"}, {"name": "Music", "date": "${t.plusDays(6)}", "amount": "${'$'}12.99"}]}"""))
    }

    fun hub(): HubState {
        val eta = java.time.OffsetDateTime.now().plusMinutes(14).toString()
        val eta2 = java.time.OffsetDateTime.now().plusMinutes(31).toString()
        val j = org.json.JSONObject(
            """
            {"counts": {"rooms": 3, "tasks": 2, "porch": 1, "mail": 4, "calendar": 2},
             "today": {"greeting": "Good morning", "weather": "Sunny, 27 degrees.", "events_left": 2, "tasks_due": 3, "tasks_overdue": 0,
                       "birthdays": ["Sam"], "later": [{"time": "5:00 pm", "title": "Swimming"}, {"time": "7:30 pm", "title": "Dinner at Kate's"}], "next": {"title": "School pick-up", "time": "3:15 pm", "leave_by": "2:55 pm", "minutes": 14}},
             "macros": {"kcal": 1240, "kcal_target": 2200, "protein": 72, "protein_target": 140, "file_id": "f",
                        "usual": {"key": "s", "name": "Chicken wrap", "why": "Your usual lunch", "kcal": 551, "guess": false}},
             "social": {"rooms": {"unread": 4, "items": [{"name": "Weekend plans", "unread": 1}, {"name": "Family", "where": "Home", "unread": 2}, {"name": "Sam", "where": "Direct message", "unread": 1}]},
                        "porch": {"new": 2, "from": ["Mum"], "thumb": null}},
             "maps": {"places": [{"kind": "home", "name": "Home", "minutes": 18, "traffic": true}, {"kind": "work", "name": "Work", "minutes": 25}],
                      "next": {"title": "School pick-up", "minutes": 14, "leave_by_label": "2:55 pm"}},
             "trips": [{"user_id": "s", "name": "Sam", "destination": "Home", "eta": "$eta"}, {"user_id": "k3", "name": "Kate", "destination": "School", "eta": "$eta2"}],
             "health": {"weight": "82.4 kg", "unit": "kg", "series": [83.5, 83.2, null, 82.9, 82.8, 82.6, 82.4], "change": "−1.1 kg",
                        "workout": {"name": "Upper body", "date": "${LocalDate.now()}", "time": "17:30"}},
             "mail": {"unread": 4, "items": [{"from": "School office", "subject": "Excursion form"}, {"from": "Bank", "subject": "Your statement is ready"}, {"from": "Kate", "subject": "Saturday lunch?"}, {"from": "Library", "subject": "Two books due back"}]},
             "study": {"due": 3, "subject": "How tides work", "percent": 40, "next": "Spring tides", "next_url": "/study", "review_url": "/study/review",
                       "streak": 4, "today": false, "url": "/study"}}
            """.trimIndent(),
        )
        j.put("weather", weather())
        apps(j)
        return HubState(j, now(), null, 1)
    }
}
