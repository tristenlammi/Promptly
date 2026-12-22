import type { Capabilities, ProviderInfo } from "@/protocol";

const fullCapabilities: Capabilities = {
  plan_mode: true,
  approvals: true,
  questions: true,
  images: true,
  resume: true,
  interrupt: true,
  slash_commands: [
    { name: "release-notes", description: "Write release notes from the commits since the last tag", argument_hint: "[since]", kind: "skill", source: "project" },
    { name: "pdf", description: "Read, split, merge and fill in PDF files", kind: "skill", source: "user" },
    { name: "compact", description: "Summarise the conversation to free up context", argument_hint: "<what to keep>", kind: "command" },
    { name: "review", description: "Review the changes on this branch", kind: "command" },
    { name: "init", description: "Write a CLAUDE.md for this project" },
    { name: "cost", description: "Show what this session has used" },
  ],
  mcp: true,
  sub_agents: true,
  side_chat: true, goals: true, mcp_settings: true, fork: true, permission_rules: true, agent_preview: false, custom_agents: true, team_lead: true, hooks: true, steer: true,
};

/**
 * Five agents: Claude (signed in with a subscription), Codex (signed out), Copilot (not
 * installed), OpenCode (signed in with an API key) and the scripted demo agent (`fake`, as
 * the engine has it with `--fake`).
 */
export function seedProviders(): ProviderInfo[] {
  return [
    {
      id: "claude",
      name: "Claude Code",
      installed: true,
      version: "2.4.1",
      path: "/home/sam/.local/bin/claude",
      auth: { status: "signed_in", account: "sam@example.com", plan: "Max", method: "subscription" },
      models: [
        {
          id: "claude-opus-4-5",
          name: "Claude Opus",
          description: "Most capable, for hard problems",
          is_default: true,
          efforts: ["low", "medium", "high", "max"],
          default_effort: "high",
          images: true,
        },
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet",
          description: "Fast and capable for everyday work",
          is_default: false,
          efforts: ["low", "medium", "high"],
          default_effort: "medium",
          images: true,
        },
        {
          id: "claude-haiku-4-5",
          name: "Claude Haiku",
          description: "Quickest, for small tasks",
          is_default: false,
          efforts: [],
          default_effort: null,
          images: true,
        },
      ],
      capabilities: fullCapabilities,
      install_hint: null,
      sign_in_hint: null,
      problem: null,
    },
    {
      id: "codex",
      name: "Codex",
      installed: true,
      version: "0.62.0",
      path: "/home/sam/.npm-global/bin/codex",
      auth: { status: "signed_out", account: null, plan: null },
      models: [
        {
          id: "gpt-5-codex",
          name: "GPT-5 Codex",
          description: "Tuned for coding",
          is_default: true,
          efforts: ["minimal", "low", "medium", "high"],
          default_effort: "medium",
          images: true,
        },
      ],
      capabilities: { ...fullCapabilities, questions: false, sub_agents: false, slash_commands: [{ name: "review", description: "Review the working tree" }] },
      install_hint: null,
      sign_in_hint: { text: "Codex is installed but you are not signed in. Sign in once in a terminal.", command: "codex login", url: null },
      problem: null,
    },
    {
      id: "copilot",
      name: "GitHub Copilot CLI",
      installed: false,
      version: null,
      path: null,
      auth: { status: "unknown", account: null, plan: null },
      models: [],
      capabilities: { ...fullCapabilities, plan_mode: false, sub_agents: false, slash_commands: [] },
      install_hint: {
        text: "GitHub Copilot CLI is not installed. Install it with npm, then sign in.",
        command: "npm install -g @github/copilot",
        url: "https://github.com/github/copilot-cli",
      },
      sign_in_hint: null,
      problem: null,
    },
    {
      id: "opencode",
      name: "OpenCode",
      installed: true,
      version: "0.15.2",
      path: "/home/sam/.local/bin/opencode",
      auth: { status: "signed_in", account: null, plan: null, method: "api_key" },
      models: [
        { id: "anthropic/claude-sonnet-4-5", name: "Claude Sonnet (API)", description: "Billed to your API key", is_default: true, efforts: [], default_effort: null, images: true },
      ],
      capabilities: { ...fullCapabilities, plan_mode: false, questions: false, sub_agents: false, slash_commands: [] },
      install_hint: null,
      sign_in_hint: null,
      problem: null,
    },
    {
      id: "fake",
      name: "Fake agent",
      installed: true,
      version: "1.0.0",
      path: null,
      auth: { status: "signed_in", account: "Fake account", plan: "Demo", method: "subscription" },
      models: [
        { id: "fake-fast", name: "Fake Fast", description: "Quick answers.", is_default: false, efforts: ["low", "medium"], default_effort: "low", images: true },
        { id: "fake-smart", name: "Fake Smart", description: "Thinks harder.", is_default: true, efforts: ["low", "medium", "high", "max"], default_effort: "high", images: true },
      ],
      capabilities: {
        ...fullCapabilities,
        slash_commands: [
          { name: "compact", description: "Summarise the conversation so far." },
          { name: "review", description: "Review the changes made." },
          { name: "init", description: "Write a notes file about this project." },
        ],
      },
      install_hint: null,
      sign_in_hint: null,
      problem: null,
    },
  ];
}