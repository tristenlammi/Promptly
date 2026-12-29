import { ArrowUp, Camera } from "lucide-react";
import { useState } from "react";

import { IconButton } from "@/components/shared/IconButton";

/** "What do you want to learn?", with the camera for homework. Once something
 *  is written the camera makes room for the arrow. */
export function LearnBox({ onLearn, onPhoto, autoFocus, placeholder = "What do you want to learn?" }: { onLearn: (what: string) => void; onPhoto: () => void; autoFocus?: boolean; placeholder?: string }) {
  const [text, setText] = useState("");
  const go = () => {
    const t = text.trim();
    if (t.length < 2) return;
    setText("");
    onLearn(t);
  };
  return (
    <form
      className="sh-ask"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <input
        aria-label="What do you want to learn?"
        placeholder={placeholder}
        value={text}
        maxLength={200}
        enterKeyHint="go"
        autoComplete="off"
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        data-testid="study-learn"
      />
      {text.trim() ? (
        <button type="submit" aria-label="Start a course on this" className="ui-ib motion-pop-in !h-11 !w-11 !bg-[var(--accent)] !text-[var(--on-accent)]">
          <ArrowUp className="h-5 w-5" aria-hidden />
        </button>
      ) : (
        <IconButton label="Help with homework: take a photo" icon={Camera} onClick={onPhoto} className="!h-11 !w-11" data-testid="study-photo" />
      )}
    </form>
  );
}
