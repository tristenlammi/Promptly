import { Ban, Check } from "lucide-react";
import { useAppInfo } from "@/stores";
import { CopyButton } from "@/components/providers";
import { SectionTitle } from "./ui";

const DOES_NOT = [
  "It has no telemetry and no analytics. It counts nothing and reports nothing.",
  "There is no account with us. You never sign in to this app.",
  "It sends nothing about you or your projects anywhere by itself.",
  "It never sees, asks for or stores a password, key or token for any agent.",
];

const DOES = [
  "It asks your Promptly server now and then whether it has a newer version of this app, and downloads it from there. You can turn that off under About.",
  "It asks the public npm package list for the newest version number of each agent you have, so that it can say when one is out of date. The question names the agent and nothing else.",
  "It starts the agents you already have (Claude Code, Codex and the others) as programs on this computer.",
  "Those agents talk to their own makers, under your own sign-in and plan. What they send is between you and them, as if you used them in a terminal.",
  "If you connect this computer to your Promptly account, your chats there with its models come to this computer and the answers go back. In them a model can use Promptly's own tools, and nothing on this computer.",
  "If you also open your projects to it, what your allowed devices look at (chats, files, changes) passes through your own Promptly server on its way to them. The server does not keep it. Your sign-ins are never sent.",
  "The browser stops ads and trackers by lists that come with this app. Nobody is asked about the pages you open, and what was stopped is not kept.",
  "Your threads, settings and saved points are kept in one folder on this computer.",
];

export function PrivacySection() {
  const info = useAppInfo();
  return (
    <>
      <SectionTitle title="Privacy" intro="What this app does with your code and your data, in plain words." />
      <h2 className="mb-1 mt-4 text-sm font-medium text-fg">What the app does not do</h2>
      <ul className="flex flex-col gap-1.5">
        {DOES_NOT.map((t) => (
          <li key={t} className="flex items-start gap-2 text-sm text-fg-muted">
            <Ban className="mt-0.5 size-4 shrink-0 text-success-text" />
            {t}
          </li>
        ))}
      </ul>
      <h2 className="mb-1 mt-6 text-sm font-medium text-fg">What does happen</h2>
      <ul className="flex flex-col gap-1.5">
        {DOES.map((t) => (
          <li key={t} className="flex items-start gap-2 text-sm text-fg-muted">
            <Check className="mt-0.5 size-4 shrink-0 text-fg-subtle" />
            {t}
          </li>
        ))}
      </ul>
      <h2 className="mb-1 mt-6 text-sm font-medium text-fg">Where your data lives</h2>
      <div className="flex items-center gap-2 rounded-md border border-border bg-subtle py-1 pl-2.5 pr-1">
        <code className="min-w-0 flex-1 break-all font-mono text-xs text-fg">{info?.data_dir ?? "…"}</code>
        {info ? <CopyButton text={info.data_dir} label="Copy the data folder's path" /> : null}
      </div>
      <p className="mt-1.5 text-xs text-fg-subtle">Copy the path and open it in your file manager.</p>
    </>
  );
}
