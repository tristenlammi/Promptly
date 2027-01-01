import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { backInApi } from "@/api/backIn";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { useAuthStore } from "@/store/authStore";

import { ChoosePassword, statusOf } from "./ChoosePassword";
import { Frame, Main, Page, Words } from "./parts";
import { useArrive } from "./signIn";
import { forgetTicket } from "./ticket";

type Who = Awaited<ReturnType<typeof backInApi.look>>;

/** ``/join#back.…``: the link somebody who runs this Promptly made for a
 *  person who forgot their password. A new one, and they're in. */
export function BackPage({ token }: { token: string }) {
  const me = useAuthStore((s) => s.user);
  const arrive = useArrive();
  const navigate = useNavigate();
  const [who, setWho] = useState<Who | null>(null);
  const [problem, setProblem] = useState<"dead" | "wait" | "offline" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const asked = useRef("");

  useEffect(() => {
    const key = `${token}:${attempt}`;
    if (asked.current === key) return;
    asked.current = key;
    setProblem(null);
    setWho(null);
    backInApi
      .look(token)
      .then((w) => asked.current === key && setWho(w))
      .catch((e) => {
        if (asked.current !== key) return;
        const code = statusOf(e);
        if (code === 404) forgetTicket();
        setProblem(code === 429 ? "wait" : code === undefined || code >= 500 ? "offline" : "dead");
      });
  }, [token, attempt]);

  if (problem === "dead") {
    return (
      <Frame>
        <Page
          id="back-dead"
          title="This link doesn’t work any more"
          actions={<Main onClick={() => navigate(me ? "/today" : "/forgot-password", { replace: true })}>{me ? "Open Promptly" : "See other ways in"}</Main>}
        >
          <Words>It works once, for a day, and a newer one takes its place. Ask the person who sent it for another. It only takes them a moment.</Words>
        </Page>
      </Frame>
    );
  }
  if (problem) {
    return (
      <Frame>
        <Page id={problem} title={problem === "wait" ? "One moment" : "Can’t reach Promptly"} actions={<Main onClick={() => setAttempt((n) => n + 1)}>Try again</Main>}>
          <Words>
            {problem === "wait"
              ? "There were a lot of tries from here just now. Wait a few minutes, then try again."
              : "Check that you’re online. Some homes’ Promptly only opens on their own Wi-Fi."}
          </Words>
        </Page>
      </Frame>
    );
  }
  if (!who) {
    return (
      <Frame>
        <div className="flex flex-1 items-center justify-center" aria-busy="true" aria-label="Opening">
          <span className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--border)] border-t-[var(--text-muted)]" />
        </div>
      </Frame>
    );
  }
  // Opened where somebody else is signed in, like the computer it was made on.
  if (me && me.username !== who.username) {
    return (
      <Frame>
        <Page
          id="back-for-someone-else"
          title={`This one is for ${who.username}`}
          actions={<Main onClick={() => navigate("/today", { replace: true })}>Back to Promptly</Main>}
        >
          <Words>
            You’re signed in here as {me.username}. The link is still good: send it to {who.username}, or have them scan it with their own phone.
          </Words>
        </Page>
      </Frame>
    );
  }
  return (
    <Frame>
      <ChoosePassword
        name={who.username}
        badge={<UserAvatar name={who.username} avatarUrl={who.avatar_url} color={who.color} size={96} initialsCount={2} />}
        save={(password) => backInApi.use(token, password)}
        onDead={() => {
          forgetTicket();
          setProblem("dead");
        }}
        onIn={(res) => {
          forgetTicket();
          arrive(res, "/today");
        }}
      />
    </Frame>
  );
}
