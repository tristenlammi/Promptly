import { tildePath } from "@/lib/format";
import { getShell } from "@/lib/shell";
import { useAppInfo } from "@/stores";
import { CopyButton } from "@/components/providers";
import { AdBlockerRow } from "./browser/Shield";
import { Row, SectionTitle } from "./ui";
import { UpdateRows } from "./UpdateRows";

const PLATFORMS: Record<string, string> = { windows: "Windows", linux: "Linux", macos: "macOS" };

export function AboutSection() {
  const info = useAppInfo();
  return (
    <>
      <SectionTitle title="About" intro="Promptly on your computer: your own server, a browser with your passwords and, if you turn it on, projects for AI coding agents." />
      <Row label="Version">
        <span className="text-sm text-fg-muted">{info?.version ?? "…"}</span>
      </Row>
      <UpdateRows />
      <Row label="Platform">
        <span className="text-sm text-fg-muted">{info ? (PLATFORMS[info.platform] ?? info.platform) : "…"}</span>
      </Row>
      <Row label="Data folder" hint="Threads, settings, saved points and worktrees.">
        <span className="flex max-w-[22rem] items-center gap-1">
          <code className="min-w-0 break-all font-mono text-xs text-fg-muted" title={info?.data_dir}>
            {info ? tildePath(info.data_dir, info.home_dir) : "…"}
          </code>
          {info ? <CopyButton text={info.data_dir} label="Copy the data folder's path" /> : null}
        </span>
      </Row>
      {getShell()?.web ? <AdBlockerRow /> : null}
    </>
  );
}
