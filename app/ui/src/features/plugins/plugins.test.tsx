import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { call } from "@/lib/engine";
import { PluginsPage } from "@/features/plugins";
import { inProject, withProject } from "@/stores";
import type { Plugin } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { inTheClear, standing, toolLabel } from "./words";

const opened = vi.hoisted(() => vi.fn());
vi.mock("@/lib/openExternal", () => ({ openExternal: opened }));

let env: Awaited<ReturnType<typeof setupMockEngine>>;
beforeEach(async () => {
  env = await setupMockEngine();
  opened.mockClear();
});
afterEach(() => env.stop());

function show() {
  render(
    <TooltipProvider>
      <PluginsPage />
      <Toaster />
    </TooltipProvider>,
  );
  return userEvent.setup();
}
const one = async (id: string) => (await call("plugins.list", {})).plugins.find((p) => p.id === id);

describe("Plugins", () => {
  it("connects one from the list, and says what each of its tools may do", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Connect Blender" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).getByText(/Start MCP Server/)).toBeInTheDocument();
    await user.click(within(box).getByRole("button", { name: "Connect" }));

    // The same dialog goes on as the plugin it became.
    const tools = await within(box).findByRole("region", { name: "What it can do" });
    expect(within(box).getByRole("status")).toHaveTextContent("4 tools · every project");
    await user.click(within(within(tools).getByRole("radiogroup", { name: "Execute blender code: may it be used" })).getByRole("radio", { name: "Block" }));
    await waitFor(async () => expect((await one("blender"))!.tools.find((t) => t.name === "execute_blender_code")!.say).toBe("block"));
    await user.click(within(tools).getByRole("button", { name: "Allow the 3 that only look" }));
    await waitFor(async () => expect((await one("blender"))!.tools.filter((t) => t.say === "allow")).toHaveLength(3));
    expect(within(tools).queryByRole("button", { name: /only look/ })).toBeNull();

    // Only some projects.
    await user.click(within(box).getByRole("radio", { name: "Only some" }));
    const acme = await within(box).findByRole("checkbox", { name: "acme-web" });
    await waitFor(() => expect(acme).toBeChecked());
    await user.click(acme);
    await waitFor(async () => expect((await one("blender"))!.projects).not.toContain("p-acme-web"));

    await user.click(within(box).getByRole("button", { name: "Remove" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Remove Blender?" })).getByRole("button", { name: "Remove" }));
    await screen.findByRole("button", { name: "Connect Blender" });
    expect(await one("blender")).toBeUndefined();
  });

  it("opens the sign-in page and is connected once that is done", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Connect Linear" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign in and connect" }));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("https://linear.example/sign-in"));
    await waitFor(async () => expect((await one("linear"))!.status).toBe("connected"));
  });

  it("asks where the person's own server is, and says when the key would travel openly", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Connect Home Assistant" }));
    const box = await screen.findByRole("dialog");
    const at = within(box).getByLabelText("Address of your Home Assistant");
    expect(at).toHaveAttribute("type", "text");
    await user.type(at, "homeassistant.local:8123");
    await user.type(within(box).getByLabelText("Access token"), "abc");
    await user.click(within(box).getByRole("button", { name: "Connect" }));
    // Said where it was typed, which is still there.
    expect(await within(box).findByRole("alert")).toHaveTextContent("Begin the address with http://");
    expect(within(box).queryByText(/sent unencrypted/)).toBeNull();
    await user.clear(at);
    await user.type(at, "http://wrong.local:8123");
    expect(within(box).getByText(/sent unencrypted/)).toBeInTheDocument();
    await user.click(within(box).getByRole("button", { name: "Connect" }));

    // It doesn't answer: the address is there to be put right, and the key is not shown.
    await within(box).findByText(/It could not be reached/);
    const again = await within(box).findByLabelText("Address of your Home Assistant");
    expect(again).toHaveValue("http://wrong.local:8123");
    expect(within(box).getByLabelText("Access token")).toHaveValue("");
    await user.clear(again);
    await user.type(again, "https://home.example.org");
    expect(within(box).queryByText(/sent unencrypted/)).toBeNull();
    await user.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await one("home-assistant")).toMatchObject({ status: "connected", address: "https://home.example.org" }));
  });

  it("adds the person's own Promptly without a key, with every tool asking first", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Connect Promptly" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).getByText(/never see Passwords, Rooms, Porch/)).toBeInTheDocument();
    expect(within(box).queryByRole("textbox")).toBeNull();
    await user.click(within(box).getByRole("button", { name: "Connect" }));
    await within(box).findByText(/put to you first even in a chat with full access/);
    expect((await one("promptly-apps"))!.tools.every((t) => t.say === "ask")).toBe(true);
    expect(within(box).queryByRole("button", { name: /Change/ })).toBeNull();
  });

  it("asks for the key it needs, and for the program it is started with", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Connect GitHub" }));
    let box = await screen.findByRole("dialog");
    expect(within(box).getByRole("button", { name: "Connect" })).toBeDisabled();
    const key = within(box).getByLabelText("Access token");
    expect(key).toHaveAttribute("type", "password");
    await user.type(key, "abc");
    expect(within(box).getByRole("button", { name: "Connect" })).toBeEnabled();
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Connect Godot" }));
    box = await screen.findByRole("dialog");
    await user.click(within(box).getByRole("button", { name: "Get Node.js" }));
    expect(opened).toHaveBeenCalledWith("https://nodejs.org/");
  });

  it("adds one of the person's own, and says what is wrong with it", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Add your own" }));
    const box = await screen.findByRole("dialog");
    await user.type(within(box).getByLabelText("Name"), "My tracker");
    await user.type(within(box).getByLabelText("Address"), "tracker");
    await user.click(within(box).getByRole("button", { name: "Connect" }));
    expect(await within(box).findByRole("alert")).toHaveTextContent("not a web address");
    await user.click(within(box).getByRole("radio", { name: "Program on this computer" }));
    await user.clear(within(box).getByLabelText("Command"));
    await user.type(within(box).getByLabelText("Command"), `node "C:\\my tools\\t.js" -v`);
    const keys = within(box).getByLabelText("Keys and settings (optional)");
    await user.type(keys, "nonsense");
    expect(within(box).getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.clear(keys);
    await user.type(keys, "API_KEY=x=y");
    await user.click(within(box).getByRole("button", { name: "Connect" }));
    await waitFor(async () => expect(await one("my-tracker")).toMatchObject({ server: { type: "program", command: "node", args: ["C:\\my tools\\t.js", "-v"] }, keeps: ["API_KEY"] }));
    expect(await screen.findByRole("heading", { name: "My tracker" })).toBeInTheDocument();
  });

  it("finds by name or by what it is for, and offers the person's own when nothing fits", async () => {
    const user = show();
    const search = await screen.findByLabelText("Search plugins");
    await user.type(search, "3d models");
    expect(await screen.findByRole("button", { name: "Connect Blender" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Linear" })).toBeNull();
    await user.type(search, "zzz");
    expect(await screen.findByText("Nothing matches")).toBeInTheDocument();
  });

  it("says how each stands", () => {
    const p = { on: true, status: "connected", everywhere: true, projects: ["a"], tools: [{}], trouble: null } as unknown as Plugin;
    expect(standing(p).text).toBe("1 tool · all projects but 1");
    expect(standing({ ...p, everywhere: false }).text).toBe("1 tool · 1 project");
    expect(standing({ ...p, status: "failed" })).toEqual({ text: "Not answering", tone: "bad" });
    expect(standing({ ...p, on: false, status: "failed" }).text).toBe("Off");
    expect([inProject(p, "a"), inProject(p, "b")]).toEqual([false, true]);
    expect(withProject(p, "a", true)).toEqual([]);
    expect(withProject({ ...p, everywhere: false }, "b", true)).toEqual(["a", "b"]);
    expect(toolLabel({ name: "get_scene-info" })).toBe("Get scene info");
  });
});

it("knows an address where a key can be read on its way", () => {
  for (const yes of ["http://homeassistant.local:8123", " HTTP://192.168.1.4", "http://localhost.evil.org/"]) expect(inTheClear(yes), yes).toBe(true);
  for (const no of ["", "https://a.org", "http://localhost:8123", "http://127.0.0.1", "http://[::1]:3/", "homeassistant.local"]) expect(inTheClear(no), no).toBe(false);
});
