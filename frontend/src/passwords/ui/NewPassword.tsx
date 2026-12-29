// Choosing a vault password: the same two boxes and the same rule wherever that happens.
import { useMemo, useState } from "react";

import { strengthOf } from "../core/strength";
import { MIN_PASSWORD } from "../core/vault";
import { inputClass, Label } from "./kit";
import { StrengthMeter } from "./Strength";

export type NewPassword = {
  password: string;
  again: string;
  setPassword: (s: string) => void;
  setAgain: (s: string) => void;
  clear: () => void;
  /** What's wrong with it, or "". */
  check: () => Promise<string>;
  inputs: string[];
};

export function useNewPassword(username = ""): NewPassword {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const inputs = useMemo(() => [username], [username]);
  return {
    password,
    again,
    setPassword,
    setAgain,
    inputs,
    clear: () => {
      setPassword("");
      setAgain("");
    },
    check: async () => {
      if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A few random words work well.`;
      if ((await strengthOf(password, inputs)).score < 3) return "That's too easy to guess. Try four or five random words.";
      if (password !== again) return "Those two aren't the same.";
      return "";
    },
  };
}

export function NewPasswordFields({ fields, focus, label = "New vault password" }: { fields: NewPassword; focus?: boolean; label?: string }) {
  return (
    <>
      <div className="grid gap-2">
        <Label text={label} hint="Four or five random words are strong and easy to remember.">
          <input className={inputClass} type="password" data-autofocus={focus ? "" : undefined} autoComplete="new-password" value={fields.password} onChange={(e) => fields.setPassword(e.target.value)} />
        </Label>
        <StrengthMeter password={fields.password} inputs={fields.inputs} />
      </div>
      <Label text="Type it again">
        <input className={inputClass} type="password" autoComplete="new-password" value={fields.again} onChange={(e) => fields.setAgain(e.target.value)} />
      </Label>
    </>
  );
}
