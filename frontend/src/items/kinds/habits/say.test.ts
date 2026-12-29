import { describe, expect, it } from "vitest";

import { blankHabit, describeHabit } from "./util";
import { pictureOf } from "./pictures";
import { fieldsOf, understand } from "./say";
import type { HabitsData } from "./types";

const none = { habits: [], settings: {}, reviews: [] } as unknown as HabitsData;
/** [what is typed, its name, what the card then says] */
const LINES: [string, string, string][] = [
  ["Read 20 minutes every evening", "Read", "Every evening, 20 minutes"],
  ["Play guitar 10 minutes every evening", "Play guitar", "Every evening, 10 minutes"],
  ["Floss before bed", "Floss", "Every evening"],
  ["Walk 10 minutes after lunch", "Walk", "Every afternoon, 10 minutes"],
  ["Gym three times a week", "Gym", "Three times a week"],
  ["Ring Mum each week", "Ring Mum", "Once a week"],
  ["drink 8 glasses of water", "Drink water", "Every day, 8 glasses"],
  ["Vitamins every morning at 7:30", "Vitamins", "Every morning"],
  ["Spanish on weekdays", "Spanish", "Monday to Friday"],
  ["Practise piano Monday to Friday", "Practise piano", "Monday to Friday"],
  ["Swim on Tuesdays and Thursdays", "Swim", "Tue and Thu"],
  ["Water the plants every 3 days", "Water the plants", "Every 3 days"],
  ["Stop smoking", "No smoking", "Every day, giving it up"],
  ["No phone in bed", "No phone in bed", "Every evening, giving it up"],
  ["10 push-ups every morning", "Push-ups", "Every morning, 10 push-ups"],
  ["meditate for half an hour", "Meditate", "Every day, 30 minutes"],
  ["8,000 steps a day", "Steps", "Every day, 8000 steps"],
  ["Brush teeth twice a day", "Brush teeth", "Every day, 2 times"],
  ["Tidy up at weekends", "Tidy up", "At weekends"],
  ["Call Dad on Sunday", "Call Dad", "On Sundays"],
  ["Take a photo", "Take a photo", "Every day"],
];

describe("a habit in one line", () => {
  it.each(LINES)("%s", (line, name, says) => {
    const s = understand(line);
    expect(s.name).toBe(name);
    expect(describeHabit(blankHabit(none, fieldsOf(s)))).toBe(says);
  });

  it("hears the time, and what it hangs on", () => {
    expect(understand("Vitamins at 7:30").reminders).toEqual(["07:30"]);
    expect(understand("Read at 9 every evening").reminders).toEqual(["21:00"]);
    expect(understand("Walk at 6pm").time_of_day).toBe("evening");
    expect(understand("Floss before bed").intention).toBe("Before bed");
  });

  it("knows which app may already have it", () => {
    expect(understand("Gym three times a week").follows).toBe("workout");
    expect(understand("8 glasses of water").follows).toBe("water");
    expect(understand("Water the plants").follows).toBeNull();
    expect(understand("Write in my journal").follows).toBe("entry");
  });
});

describe("the picture in the circle", () => {
  it("matches an old emoji, keeps one nothing fits, and guesses from the name", () => {
    expect(pictureOf({ name: "x", emoji: "🧘🏽‍♀️" })).toBe("person-standing");
    expect(pictureOf({ name: "Chess", emoji: "♟️" })).toBe("");
    expect(pictureOf({ name: "Phone away" })).toBe("smartphone");
    expect(pictureOf({ name: "Ring Mum" })).toBe("phone");
    expect(pictureOf({ name: "Water the plants" })).toBe("sprout");
    expect(pictureOf({ name: "Zorb" })).toBe("sparkles");
  });
});
