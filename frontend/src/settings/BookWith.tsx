import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { bookingApi, type BookingDetails } from "@/api/booking";
import { Button } from "@/components/shared/Button";
import { Field, TextInput } from "@/components/shared/Field";
import { apiErrorMessage } from "@/utils/apiError";

import { Row, Rows } from "./parts";

const KEY = ["booking", "status"];

/** The name, email and phone a place gets when Promptly books there. The three
 *  belong together: a form with two of them is worth nothing. */
export function BookWith() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: bookingApi.status });
  const [own, setOwn] = useState<Partial<BookingDetails>>({});
  const [state, setState] = useState<"" | "busy" | "saved" | string>("");
  if (!data?.may || !data.details) return null;
  const now = { name: data.details.name, email: data.details.email, phone: data.details.phone, ...own };
  const set = (k: keyof BookingDetails) => (e: { target: { value: string } }) => (setState(""), setOwn({ ...own, [k]: e.target.value }));
  const wrong = state && state !== "busy" && state !== "saved" ? state : "";
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    try {
      await bookingApi.saveDetails(now);
      await qc.invalidateQueries({ queryKey: KEY });
      setOwn({});
      setState("saved");
    } catch (x) {
      setState(apiErrorMessage(x, "Couldn't save that. Try again."));
    }
  };
  return (
    <Rows title="When Promptly books for you">
      <Row at="booking" title="What you book with" detail="Only the place gets it, when you book there." under>
        <form onSubmit={(e) => void save(e)} className="flex w-full flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" className="sm:col-span-2">
              <TextInput autoComplete="name" maxLength={120} value={now.name} onChange={set("name")} />
            </Field>
            <Field label="Email">
              <TextInput type="email" autoComplete="email" maxLength={254} value={now.email} onChange={set("email")} />
            </Field>
            <Field label="Phone">
              <TextInput type="tel" autoComplete="tel" maxLength={40} value={now.phone} onChange={set("phone")} />
            </Field>
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" loading={state === "busy"} disabled={!Object.keys(own).length || !now.name.trim() || !now.email.trim() || !now.phone.trim()}>
              Save
            </Button>
            <span role="status" className={wrong ? "text-[length:var(--t-small)] text-[var(--danger-ink)]" : "ui-small"}>
              {wrong || (state === "saved" ? "Saved" : "")}
            </span>
          </div>
        </form>
      </Row>
    </Rows>
  );
}
