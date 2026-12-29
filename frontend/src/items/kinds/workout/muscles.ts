/* The muscles as a person sorts them, for finding an exercise and for "enough
 * for the back last week". */
import type { Exercise } from "./types";

export const GROUPS: { id: string; label: string; of: string[] }[] = [
  { id: "legs", label: "Legs", of: ["quads", "glutes", "hamstrings", "adductors", "abductors", "calves"] },
  { id: "back", label: "Back", of: ["lats", "upper_back", "traps", "lower_back"] },
  { id: "chest", label: "Chest", of: ["chest"] },
  { id: "shoulders", label: "Shoulders", of: ["side_delts", "front_delts", "rear_delts"] },
  { id: "arms", label: "Arms", of: ["biceps", "triceps", "forearms"] },
  { id: "belly", label: "Belly", of: ["abs", "obliques"] },
];

/** The part of the body an exercise is for; "cardio" for runs and classes. */
export const groupOf = (ex: Exercise): string => (ex.pattern === "cardio" ? "cardio" : GROUPS.find((g) => g.of.includes(ex.primary[0]))?.id ?? "belly");
export const labelOf = (group: string) => (group === "cardio" ? "Cardio" : GROUPS.find((g) => g.id === group)?.label ?? "");
