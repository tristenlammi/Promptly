import { appHandlers } from "./app";
import { briefHandlers } from "./brief";
import { browserHandlers } from "./browser";
import { checkpointHandlers } from "./checkpoints";
import type { HandlerContext, Handlers } from "./common";
import { fileHandlers } from "./files";
import { gitHandlers } from "./git";
import { issueHandlers } from "./issues";
import { jobHandlers } from "./jobs";
import { pluginHandlers } from "./plugins";
import { projectHandlers } from "./projects";
import { providerHandlers } from "./providers";
import { runningHandlers } from "./running";
import { terminalHandlers } from "./terminal";
import { threadHandlers } from "./threads";
import { turnHandlers } from "./turns";
import { mapHandlers } from "./map";
import { usageHandlers } from "./usage";

export type { HandlerContext, Handlers } from "./common";

/** Every method of the protocol; the type makes a missing one a compile error. */
export function createHandlers(ctx: HandlerContext): Handlers {
  return {
    ...appHandlers(ctx),
    ...providerHandlers(ctx),
    ...usageHandlers(ctx),
    ...mapHandlers(ctx),
    ...briefHandlers(ctx),
    ...issueHandlers(ctx),
    ...jobHandlers(ctx),
    ...projectHandlers(ctx),
    ...threadHandlers(ctx),
    ...turnHandlers(ctx),
    ...browserHandlers(ctx),
    ...checkpointHandlers(ctx),
    ...gitHandlers(ctx),
    ...fileHandlers(ctx),
    ...terminalHandlers(ctx),
    ...runningHandlers(ctx),
    ...pluginHandlers(ctx),
  };
}
