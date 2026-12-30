import { Button, Switch, toast } from "@/components/ui";
import { promptly } from "@/features/promptly";
import type { PpBooking, PpLend } from "@/lib/shell";
import { Row } from "./ui";

/** Booking appointments from this computer: whether it may, and with what. */
export function Booking({ booking, link, run, busy }: { booking: PpBooking; link: PpLend["state"]; run: (what: () => Promise<void> | undefined) => Promise<void>; busy: boolean }) {
  const shell = promptly();
  if (!shell?.booking) return null;
  const { on, logins, working } = booking;
  const forget = () =>
    run(async () => {
      await shell.booking?.("forget");
      toast.success("Cleared");
    });
  return (
    <>
      <Row
        label="Book appointments from this computer"
        hint="Ask Promptly for an appointment, on any device. It opens the place's website here, out of sight, and fills in the form. Nothing is booked before you press Book it, and paying is always yours to do."
      >
        <Switch aria-label="Book appointments from this computer" checked={on} onChange={(v) => void run(() => shell.booking?.("on", { on: v }))} />
      </Row>
      {on && (link === "off" || link === "asking") ? (
        <Row label="One more step" hint={link === "off" ? "Promptly can't reach this computer yet. Connect it to your account." : "Say yes on the Promptly side, and it's ready."}>
          {link === "off" ? (
            <Button variant="primary" disabled={busy} onClick={() => void run(() => shell.lend?.())}>
              Connect
            </Button>
          ) : null}
        </Row>
      ) : null}
      {on && working ? (
        <Row label={<span role="status">Booking something for you</span>} hint="You can watch it work. Click on the page and it is yours, until you press Done.">
          <Button onClick={() => void run(() => shell.booking?.("show"))}>Show</Button>
        </Row>
      ) : null}
      {on ? (
        <>
          <Row label="Use my saved logins" hint="Signs in with Passwords when a place wants an account. With several logins for it, Promptly asks you which.">
            <Switch aria-label="Use my saved logins" checked={logins} onChange={(v) => void run(() => shell.booking?.("logins", { on: v }))} />
          </Row>
          <Row label="Clear what booking remembers" hint="Cookies and sign-ins of the places it booked at. Your own browser is a different one and stays as it is.">
            <Button disabled={busy || working} onClick={() => void forget()}>
              Clear
            </Button>
          </Row>
        </>
      ) : null}
    </>
  );
}
