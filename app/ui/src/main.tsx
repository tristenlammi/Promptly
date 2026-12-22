import { startDesktop } from "@/app/desktop";
import { boot } from "@/boot";
import { setAway } from "@/lib/away";
import { createEngine, wantsMock } from "@/lib/engine";
import { startReporting } from "@/lib/report";

startReporting();

async function start() {
  const engine = await createEngine();
  // To look at it as a phone shows it, without a phone: `?mock&away`.
  if (wantsMock() && new URLSearchParams(window.location.search).has("away")) setAway(true);
  startDesktop(engine);
  boot(engine);
}

void start();
