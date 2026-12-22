import { applySettingsPatch } from "../settings";
import type { JsonValue } from "../json";
import type { HandlerContext, HandlerGroup } from "./common";

export function appHandlers(ctx: HandlerContext): HandlerGroup<"app.info" | "settings.get" | "settings.update" | "preview.open" | "preview.answer"> {
  return {
    "app.info": () => ({ version: "0.1.0-mock", platform: "linux", data_dir: ctx.state.dataDir, home_dir: ctx.state.homeDir }),
    // The mock has no door of its own: the page is framed as it is, without the picker.
    "preview.open": (p) => ({ url: p.url, origin: new URL(p.url).origin }),
    // The mock has no agent with tools for the preview: an answer goes nowhere.
    "preview.answer": () => ({}),
    "settings.get": () => ctx.state.settings,
    "settings.update": (p) => {
      ctx.state.settings = applySettingsPatch(ctx.state.settings, p.patch as JsonValue);
      ctx.saveSettings();
      ctx.emit("settings.changed", ctx.state.settings);
      return ctx.state.settings;
    },
  };
}
