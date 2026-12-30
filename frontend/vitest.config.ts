// Unit tests for the vault's core (crypto, sync, importers, autofill), small
// shared libraries (src/lib), the voice engine's audio pipeline (rtc) and
// small layout components (rendered to static markup). They
// run in Node with no browser and no Promptly stack: `npx vitest run`.
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    include: ["src/passwords/**/*.test.ts", "src/lib/**/*.test.ts", "src/mail/**/*.test.ts", "src/maps/**/*.test.ts", "src/rooms/**/*.test.ts", "src/rtc/**/*.test.ts", "src/components/layout/**/*.test.tsx", "src/components/usage/**/*.test.tsx", "src/components/account/**/*.test.tsx", "src/components/today/**/*.test.ts", "src/components/today/**/*.test.tsx", "src/home/**/*.test.tsx", "src/home/**/*.test.ts", "src/items/**/*.test.ts", "src/items/**/*.test.tsx", "src/maps/**/*.test.tsx", "src/study/**/*.test.ts", "src/components/files/**/*.test.ts", "src/study/**/*.test.tsx", "src/projects/**/*.test.ts", "src/projects/**/*.test.tsx", "src/pages/**/*.test.tsx", "src/hooks/**/*.test.tsx", "src/join/**/*.test.ts", "src/together/**/*.test.ts", "src/clock/**/*.test.ts", "src/notes/**/*.test.ts", "src/notes/**/*.test.tsx", "src/components/chat/**/*.test.tsx", "src/components/booking/**/*.test.tsx", "src/components/shared/**/*.test.tsx", "src/theme/**/*.test.ts", "src/components/ask/**/*.test.ts", "src/components/ask/**/*.test.tsx", "src/settings/**/*.test.ts", "src/settings/**/*.test.tsx", "src/components/frame/**/*.test.ts", "src/components/frame/**/*.test.tsx", "src/components/shared/**/*.test.ts", "src/components/board/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
