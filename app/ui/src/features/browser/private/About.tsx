import { EyeOff } from "lucide-react";

/** What a new tab of a private window says under the box to type in. Only what is so. */
export function AboutPrivate() {
  return (
    <section className="private-about" aria-label="About private windows">
      <h1>
        <EyeOff className="i" />
        This window is private
      </h1>
      <div className="cols">
        <div>
          <h2>When you close it, this is gone</h2>
          <ul>
            <li>The pages you opened and your tabs</li>
            <li>Sign-ins, cookies and what you typed in forms</li>
            <li>What you allowed sites to do here</li>
          </ul>
        </div>
        <div>
          <h2>This is not hidden or stopped</h2>
          <ul>
            <li>The sites you visit still see you, and know you if you sign in</li>
            <li>Your internet provider, employer or school can see which sites you go to</li>
            <li>Files you download stay in your Downloads folder</li>
            <li>Some ads: most trackers are stopped, but the ad blocker itself can&apos;t run in a private window</li>
          </ul>
        </div>
      </div>
      <p>There is no AI chat here, and Promptly&apos;s AI can&apos;t see these tabs. Your passwords aren&apos;t filled in either: copy one from your normal window if you need it.</p>
    </section>
  );
}
