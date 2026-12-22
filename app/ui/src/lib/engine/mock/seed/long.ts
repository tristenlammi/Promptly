import { TimelineBuilder, usage } from "./builder";
import type { SeededTimeline } from "./showcase";

/** A thread with hundreds of turns, for scrolling and rendering performance work. */
export const LONG_THREAD_ID = "t-long";

/** How many turns the long thread has (five items each). */
export const LONG_THREAD_TURNS = 400;

const TOPICS = ["the invoice list", "the date helpers", "the API client", "the table styles", "the tests", "the README", "the build", "error messages"];

/** Builds the long thread's timeline cheaply: the same few shapes, numbered. */
export function buildLongTimeline(startAt: number): SeededTimeline {
  const b = new TimelineBuilder(LONG_THREAD_ID, startAt);
  for (let n = 1; n <= LONG_THREAD_TURNS; n++) {
    const topic = TOPICS[n % TOPICS.length]!;
    b.begin();
    b.user(`Step ${n}: look at ${topic} again and tidy what you find.`);
    b.think(`Turn ${n}. I'll read the files about ${topic}, run the checks, then summarise.`);
    b.add({ type: "file_read", paths: ["src/lib/api.ts", "src/lib/format.ts"] });
    b.add({
      type: "command",
      command: "npm test",
      cwd: null,
      output: `$ npm test\n\n  ✓ ${n} checks passed\n`,
      exit_code: 0,
      duration_ms: 1_200 + (n % 9) * 100,
    });
    b.say(
      `Step ${n} done: ${topic} looked fine.\n\n- Read two files\n- Ran \`npm test\` (passed)\n\n\`\`\`ts\nexport const step${n} = true;\n\`\`\``,
    );
    b.end("completed", usage(Math.min(190_000, 8_000 + n * 400), Math.round(n * 2) / 100));
  }
  return { turns: b.turns, items: b.items, nextSeq: b.nextSeq, checkpoints: [], lastTime: b.lastTime };
}
