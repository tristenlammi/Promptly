import { startDesktop } from "@/app/desktop";
import { boot } from "@/boot";
import { setAway } from "@/lib/away";
import { createEngine, wantsMock } from "@/lib/engine";
import { startReporting } from "@/lib/report";

startReporting();

async function start() {
  const query = new URLSearchParams(window.location.search);
  // The whole window with its three sides, without the desktop app: `?mock&shell=browser`.
  if (import.meta.env.DEV && wantsMock() && query.has("shell")) (await import("@/lib/engine/mock/shell")).startMockShell(query.get("shell") || "projects");
  const engine = await createEngine();
  // To look at it as a phone shows it, without a phone: `?mock&away`.
  if (wantsMock() && query.has("away")) setAway(true);
  startDesktop(engine);
  boot(engine);
}

void start();
