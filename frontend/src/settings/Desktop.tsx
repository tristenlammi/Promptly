import { useQuery } from "@tanstack/react-query";

import { ComputersPanel } from "@/components/account/ComputersPanel";
import { useDownloadInfo, WINDOWS } from "@/items/GetPromptly";
import { desktopInfo, desktopSettings } from "@/lib/desktop";
import { toast } from "@/store/toastStore";

import { Go, Row, Rows } from "./parts";

const useDesktop = () => useQuery({ queryKey: ["desktop-info"], queryFn: desktopInfo, staleTime: Infinity }).data ?? null;

async function openThere(place: "browser" | "projects") {
  if (!(await desktopSettings(place))) toast.info("Open Settings from the tray icon, or update the app.");
}

/** The browser is in Promptly for Windows, and so are its settings. */
export function Browser() {
  const app = useDesktop();
  const offer = useDownloadInfo(WINDOWS);
  // Promptly for Mac has no browser in it.
  return app && app.os !== "macos" ? (
    <Rows hint="Blocking ads and trackers, sites, history, how it looks, and your other computers.">
      <Go at="browser-own" title="The browser's settings" detail="They open in the app" onClick={() => void openThere("browser")} />
    </Rows>
  ) : (
    <Rows hint="The browser is a part of Promptly for Windows. Its settings are there: open the browser, then Settings.">
      <Go at="browser-default" to="/apps/install" title="Get Promptly for Windows" detail={offer ? `Version ${offer.version}` : "For a computer with Windows"} />
    </Rows>
  );
}

/** Your computers, and where the settings of Projects are. */
export function Projects() {
  const app = useDesktop();
  return (
    <>
      <ComputersPanel />
      <Rows title="Projects itself">
        {app ? (
          <Go
            at="projects-own"
            title="The settings of Projects"
            detail={app.projects ? "Agents, what they may do, plugins and keys" : "Projects is switched off in this app. You turn it on there."}
            onClick={() => void openThere("projects")}
          />
        ) : (
          <Row at="projects-own" title="The settings of Projects" detail="They are on the computer itself: open Projects, then Settings." />
        )}
        <Row
          at="projects-news"
          title="What your computer tells this server"
          detail="So that your other devices can say a project needs you: its name, and whether it waits, is done or went wrong. No code, no file names and nothing you wrote. You choose it under Notifications."
        />
      </Rows>
    </>
  );
}
