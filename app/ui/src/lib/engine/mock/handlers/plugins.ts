import type { Plugin, PluginCategory, PluginOffer, PluginTool } from "@/protocol";
import { fail, type HandlerContext, type HandlerGroup } from "./common";

type Methods = "plugins.list" | "plugins.add" | "plugins.connect" | "plugins.sign_in" | "plugins.update" | "plugins.remove";

const offer = (id: string, name: string, about: string, category: PluginCategory, more: Partial<PluginOffer> = {}): PluginOffer => ({
  id, name, about, category,
  server: { type: "address", url: `https://mcp.${id}.example/mcp` },
  sign_in: true, steps: [], fields: [], needs: null, note: null,
  site: `https://${id}.example/docs`,
  ...more,
});

const here = (url: string): Partial<PluginOffer> => ({ sign_in: false, server: { type: "address", url } });

const OFFERS: PluginOffer[] = [
  offer("blender", "Blender", "Build and change 3D models and scenes, and take pictures of them.", "games", {
    sign_in: false,
    server: { type: "program", command: "uvx", args: ["mcp-for-blender"] },
    steps: ["Run `uvx mcp-for-blender install-addon` in a terminal, once.", "In Blender, open Edit › Preferences › Add-ons and turn on “MCP for Blender”.", "Press N in the 3D view, open the “MCP for Blender” tab and click “Start MCP Server”."],
    note: "Made by its community, not by Blender. It can run any code inside Blender, so save your work first.",
    needs: { name: "uv", found: true, link: "https://docs.astral.sh/uv/" },
  }),
  offer("unreal", "Unreal Engine", "Work in the Unreal Editor: levels, actors, assets and blueprints.", "games", { ...here("http://127.0.0.1:8000/mcp"), steps: ["In Unreal, open Edit › Plugins, search for “Unreal MCP” and see that it is on.", "Keep your project open in the editor. The server starts with it."], note: "Epic's own, and still experimental." }),
  offer("unity", "Unity", "Work in the Unity Editor: scenes, objects, scripts and the console.", "games", here("http://127.0.0.1:1/")),
  offer("godot", "Godot", "Run a Godot project, read its errors, and make scenes.", "games", { sign_in: false, server: { type: "program", command: "npx", args: ["-y", "@coding-solo/godot-mcp"] }, needs: { name: "Node.js", found: false, link: "https://nodejs.org/" } }),
  offer("figma", "Figma", "Read the design you have open, to build it as it was drawn.", "design", here("http://127.0.0.1:3845/mcp")),
  offer("canva", "Canva", "Find, make and export designs.", "design"),
  offer("github", "GitHub", "Issues, pull requests, code and actions of your repositories.", "code", { sign_in: false, fields: [{ key: "Authorization", label: "Access token", hint: "Make one on GitHub, for just the repositories you want it to see.", link: "https://github.com/settings", optional: false }] }),
  offer("sentry", "Sentry", "Look into errors your apps reported.", "code"),
  offer("supabase", "Supabase", "Your projects' databases, tables and functions.", "code"),
  offer("cloudflare", "Cloudflare", "Workers, storage, DNS and the rest of your account.", "code"),
  offer("stripe", "Stripe", "Customers, products, payments and invoices.", "code"),
  offer("linear", "Linear", "Find, make and update issues and projects.", "work"),
  offer("notion", "Notion", "Search, read and write your pages.", "work"),
  offer("atlassian", "Jira and Confluence", "Issues in Jira and pages in Confluence.", "work"),
  offer("context7", "Context7", "Up-to-date documentation of the libraries you use.", "docs", { sign_in: false }),
];

const tool = (name: string, about: string, reads_only = false): PluginTool => ({ name, title: null, about, reads_only, say: "ask" });
const TOOLS: Record<string, PluginTool[]> = {
  blender: [
    tool("get_scene_info", "What is in the scene that is open.", true),
    tool("get_object_info", "One object: its size, place and materials.", true),
    tool("get_viewport_screenshot", "A picture of the 3D view as it is now.", true),
    tool("execute_blender_code", "Runs Python inside Blender."),
  ],
};
const PLAIN = [tool("search", "Finds things by words.", true), tool("create", "Makes a new one."), tool("delete", "Takes one away.")];

/** Plugins, kept in memory. Connecting takes a moment; a sign-in is done as soon as it is begun. */
export function pluginHandlers(ctx: HandlerContext): HandlerGroup<Methods> {
  let plugins: Plugin[] = [];
  const changed = () => ctx.emit("plugins.changed", { plugins: structuredClone(plugins) });
  const find = (id: string) => plugins.find((p) => p.id === id) ?? fail("not_found", "That plugin is not here any more.");
  const connect = async (id: string) => {
    const p = find(id);
    Object.assign(p, { status: "connecting", trouble: null });
    changed();
    await ctx.sleep(900);
    if (!plugins.includes(p) || !p.on) return;
    const o = OFFERS.find((x) => x.id === p.offer);
    if (o?.sign_in && !p.signed_in) p.status = "needs_sign_in";
    else if (p.server.type === "address" && p.server.url.startsWith("http://127.0.0.1")) Object.assign(p, { status: "failed", trouble: "Nothing answers there. Is the program open, with its server on?" });
    else {
      p.status = "connected";
      if (!p.tools.length) p.tools = structuredClone(TOOLS[p.offer ?? ""] ?? PLAIN);
    }
    changed();
  };
  const copy = (id: string) => structuredClone(find(id));
  return {
    "plugins.list": () => structuredClone({ plugins, offers: OFFERS }),
    "plugins.add": ({ offer: from, name, server, values }) => {
      const o = OFFERS.find((x) => x.id === from);
      const at = o?.server ?? server ?? fail("invalid", "Say where it is.");
      if (at.type === "address" && !/^https?:\/\//.test(at.url)) fail("invalid", "That is not a web address. It starts with https://");
      const id = o?.id ?? (name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      plugins.push({ id, name: o?.name ?? name ?? "", offer: o?.id ?? null, server: at, on: true, everywhere: true, projects: [], status: "connecting", trouble: null, keeps: Object.keys(values), signed_in: false, tools: [] });
      void connect(id);
      return copy(id);
    },
    "plugins.connect": ({ id }) => {
      void connect(id);
      return copy(id);
    },
    "plugins.sign_in": ({ id }) => {
      const p = find(id);
      void ctx.sleep(1500).then(() => {
        p.signed_in = true;
        return connect(id);
      });
      return { url: `https://${id}.example/sign-in` };
    },
    "plugins.update": ({ id, on, everywhere, projects, says }) => {
      const p = find(id);
      const was = p.on;
      Object.assign(p, { on: on ?? p.on, everywhere: everywhere ?? p.everywhere, projects: projects ?? p.projects });
      for (const t of p.tools) t.say = says[t.name] ?? t.say;
      changed();
      if (p.on && !was) void connect(id);
      return copy(id);
    },
    "plugins.remove": ({ id }) => {
      plugins = plugins.filter((p) => p.id !== id);
      changed();
      return structuredClone({ plugins, offers: OFFERS });
    },
  };
}
