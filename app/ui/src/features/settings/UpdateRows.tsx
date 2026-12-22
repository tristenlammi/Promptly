import { useState } from "react";
import { Button, Switch } from "@/components/ui";
import { UpdateButton, updates, useUpdateStore } from "@/features/updates";
import type { PpUpdateState } from "@/lib/shell";
import { Row } from "./ui";

/** Where updating stands, in a sentence. */
function line({ stage, version, auto }: PpUpdateState): string {
  switch (stage) {
    case "off":
      return "This copy isn't the installed app, so it isn't updated.";
    case "no_server":
      return "New versions come from your Promptly server. Connect it on the Promptly side of the app to get them.";
    case "idle":
      return "Not looked yet.";
    case "looking":
      return "Looking…";
    case "current":
      return "You have the newest version.";
    case "absent":
      return "Your Promptly server doesn't hand out Promptly Projects yet. Updating the server may bring it.";
    case "unreachable":
      return "Couldn't get an answer from your Promptly server. It is tried again by itself.";
    case "getting":
      return `Downloading version ${version}…`;
    case "ready":
      return auto ? `Version ${version} is ready. It goes in the next time the app starts, or now if you restart.` : `Version ${version} is ready. Restart to put it in place.`;
    case "by_hand":
      return `Version ${version} is out. It has to be installed by hand: download it from your server's install page and open it. Your projects and chats stay.`;
    case "refused":
      return `Your server offers version ${version}, but it isn't signed by the maker of this app, so it was not installed.`;
  }
}

/** New versions of the app. Desktop app only. */
export function UpdateRows() {
  const state = useUpdateStore((s) => s.state);
  const [looking, setLooking] = useState(false);
  if (!state) return null;
  const look = async () => {
    setLooking(true);
    await updates()
      ?.look()
      .catch(() => {});
    setLooking(false);
  };
  const newer = state.stage === "ready" || state.stage === "by_hand";
  return (
    <>
      <Row label="Updates" hint={<span role="status">{line(state)}</span>}>
        {newer ? (
          <UpdateButton />
        ) : state.stage === "off" || state.stage === "no_server" ? null : (
          <Button loading={looking || state.stage === "looking" || state.stage === "getting"} onClick={() => void look()}>
            Check now
          </Button>
        )}
      </Row>
      {state.stage === "off" ? null : (
        <Row
          label="Update by itself"
          hint="New versions are downloaded quietly and put in place when the app starts, never while agents are working. Only versions signed by the app's maker are installed."
        >
          <Switch aria-label="Update by itself" checked={state.auto} onChange={(v) => void updates()?.setAuto(v)} />
        </Row>
      )}
    </>
  );
}
