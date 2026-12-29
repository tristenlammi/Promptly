import { toast } from "@/store/toastStore";

import { More, Rows, Words } from "../parts";
import { numberOf, WithSettings } from "./form";

const GB = 1024 ** 3;
/** 10, 0.49: no more digits than a person would type. */
const inGb = (bytes: number | null | undefined) => (bytes == null ? "" : String(Math.round((bytes / GB) * 100) / 100));

/** What each person may use, unless they have a limit of their own. */
export function Limits() {
  return (
    <WithSettings>
      {({ now, busy, save }) => {
        const wrong = (words: string) => {
          toast.error(words);
          return false;
        };
        const field = { disabled: busy, inputMode: "decimal" as const, placeholder: "No limit" };
        return (
          <>
            <Rows title="For each person" hint="Empty is no limit. Someone with a limit of their own (under People) keeps it.">
              <Words
                at="limit-storage"
                title="Storage (GB)"
                detail="Files shared by an admin don't count."
                value={inGb(now.default_storage_cap_bytes)}
                {...field}
                onSave={(v) => {
                  const n = numberOf(v, { whole: false });
                  return n === undefined ? wrong("That isn't a number of GB.") : save({ default_storage_cap_bytes: n === null ? null : Math.round(n * GB) });
                }}
              />
              <Words
                at="limit-day"
                title="AI in a day (tokens)"
                detail="A page of text is about 500 tokens, both ways."
                value={now.default_daily_token_budget == null ? "" : String(now.default_daily_token_budget)}
                {...field}
                onSave={(v) => {
                  const n = numberOf(v);
                  return n === undefined ? wrong("That isn't a whole number.") : save({ default_daily_token_budget: n });
                }}
              />
              <Words
                at="limit-month"
                title="AI in a month (tokens)"
                value={now.default_monthly_token_budget == null ? "" : String(now.default_monthly_token_budget)}
                {...field}
                onSave={(v) => {
                  const n = numberOf(v);
                  return n === undefined ? wrong("That isn't a whole number.") : save({ default_monthly_token_budget: n });
                }}
              />
            </Rows>
            <More>
              <Rows>
                <Words
                  at="limit-upload"
                  title="Largest file (GB)"
                  value={inGb(now.max_upload_bytes_large)}
                  {...field}
                  placeholder="10"
                  onSave={(v) => {
                    const n = numberOf(v, { whole: false });
                    return n === undefined || n === 0 ? wrong("It has to be more than 0 GB.") : save({ max_upload_bytes_large: n === null ? null : Math.round(n * GB) });
                  }}
                />
                <Words
                  at="limit-searches"
                  title="Web searches in one answer"
                  detail="From 1 to 20. More for long questions, fewer to spare your search account."
                  value={String(now.chat_max_web_searches_per_turn)}
                  {...field}
                  placeholder="5"
                  onSave={(v) => {
                    const n = numberOf(v, { min: 1, max: 20 });
                    return n == null ? wrong("Choose a number from 1 to 20.") : save({ chat_max_web_searches_per_turn: n });
                  }}
                />
              </Rows>
            </More>
          </>
        );
      }}
    </WithSettings>
  );
}
