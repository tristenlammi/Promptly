import { waitFor } from "@testing-library/react";
import { setEngine } from "@/lib/engine";
import { MockEngine, type MockEngineOptions } from "@/lib/engine/mock";
import { dropUnsentUi, resetStores, startSync } from "@/stores";

/**
 * For tests: a fresh mock engine (instant speed), set as the app's engine, with the stores
 * emptied and synced to it, and connected. Call `stop()` in afterEach.
 *
 * ```ts
 * let env: Awaited<ReturnType<typeof setupMockEngine>>;
 * beforeEach(async () => { env = await setupMockEngine(); });
 * afterEach(() => env.stop());
 * ```
 */
export async function setupMockEngine(options: MockEngineOptions = {}) {
  resetStores();
  const engine = new MockEngine({ speed: "instant", ...options });
  setEngine(engine);
  const stopSync = startSync(engine);
  engine.connect();
  await waitFor(() => {
    if (engine.state.status !== "open") throw new Error("not open yet");
  });
  return {
    engine,
    stop() {
      // A panel size on its way to be remembered has nowhere to go any more.
      dropUnsentUi();
      stopSync();
      engine.close();
      setEngine(null);
    },
  };
}
