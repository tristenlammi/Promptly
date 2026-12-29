import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Check, Download, Upload } from "lucide-react";

import { authApi } from "@/api/auth";
import { chatApi } from "@/api/chat";
import { apiClient } from "@/api/client";
import { BLOCKED_KEY, peopleHubApi } from "@/api/peopleHub";
import { ImportConversationsModal } from "@/components/chat/ImportConversationsModal";
import { unblockPerson } from "@/components/people/blockActions";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { EmptyState } from "@/components/shared/EmptyState";
import { List, ListRow } from "@/components/shared/ListRow";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { UserAvatar, defaultColorForUserId } from "@/components/shared/UserAvatar";
import { UserAvatar as PersonFace } from "@/rooms/components/ui";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { CURRENCIES, detectedZone, zones } from "./lists";
import { Choice, Go, More, Pick, Row, Rows, Words } from "./parts";
import { usePrefs } from "./save";

const SWATCHES: [string, string][] = [
  ["#D97757", "Terracotta"],
  ["#4F46E5", "Indigo"],
  ["#0EA5E9", "Sky blue"],
  ["#10B981", "Green"],
  ["#F59E0B", "Amber"],
  ["#EF4444", "Red"],
  ["#A855F7", "Purple"],
  ["#14B8A6", "Teal"],
];

/** You, as others see you. */
export function You() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const file = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const auto = defaultColorForUserId(user?.id);

  const run = async (what: () => Promise<typeof user>, wrong: string) => {
    setBusy(true);
    try {
      const next = await what();
      if (next) setUser(next);
    } catch (e) {
      toast.error(apiErrorMessage(e, wrong));
    } finally {
      setBusy(false);
    }
  };
  const colour = (c: string | null) => void run(() => authApi.updateProfile({ avatar_color: c }), "Couldn't save the colour. Try again.");

  return (
    <>
      <div className="flex items-center gap-4 px-1">
        <UserAvatar name={user?.username ?? "?"} userId={user?.id} avatarUrl={user?.avatar_url} color={user?.avatar_color} size={72} initialsCount={2} />
        <div className="min-w-0">
          <p className="truncate text-[length:var(--t-title)] font-semibold leading-tight">{user?.username}</p>
          {user?.email && <p className="ui-small truncate">{user.email}</p>}
        </div>
      </div>
      <Rows>
        <Row at="picture" title="Picture" detail="Others see it beside your name.">
          <span className="flex items-center gap-1">
            {user?.avatar_url && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => authApi.deleteAvatar(), "Couldn't remove the picture. Try again.")}>
                Remove
              </Button>
            )}
            <Button size="sm" disabled={busy} onClick={() => file.current?.click()}>
              {user?.avatar_url ? "Change" : "Choose"}
            </Button>
          </span>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            aria-label="Choose a picture"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void run(() => authApi.uploadAvatar(f), "Couldn't use that picture. Try another one.");
            }}
          />
        </Row>
        <Row at="colour" title="Your colour" detail="Behind your initials, and your cursor in things you share." under>
          <div role="radiogroup" aria-label="Your colour" className="flex flex-wrap items-center gap-1">
            {[["", "Automatic"] as [string, string], ...SWATCHES].map(([c, name]) => {
              const on = (user?.avatar_color ?? "") === c;
              return (
                <button key={name} type="button" role="radio" aria-checked={on} aria-label={name} title={name} disabled={busy} onClick={() => colour(c || null)} className="grid h-10 w-10 place-items-center rounded-full">
                  <span
                    className={cn("grid h-7 w-7 place-items-center rounded-full transition-shadow", on && "shadow-[0_0_0_2px_var(--card),0_0_0_4px_var(--highlight)]")}
                    style={{ background: c || auto }}
                  >
                    {on ? <Check className="h-4 w-4 text-white" /> : !c && <span className="text-[length:var(--t-small)] font-semibold text-white">A</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </Row>
      </Rows>
    </>
  );
}

/** What Promptly takes into account in every answer. */
export function About() {
  const { settings, save } = usePrefs();
  const place = settings.location ?? "";
  const zone = settings.timezone ?? "";
  const currency = settings.currency ?? "";
  const now = useMemo(() => {
    if (!zone) return "";
    try {
      return new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date());
    } catch {
      return "";
    }
  }, [zone]);
  const known = [now, place, currency].filter(Boolean);
  return (
    <>
      <p className="ui-small px-1">Say it once, and every answer takes it into account.</p>
      <Rows>
        <Words at="location" title="Where you live" wide value={place} maxLength={120} placeholder="Town, region and country" autoComplete="off" onSave={(location) => save({ location })} />
        <Pick at="currency" title="Money" detail="The currency prices are given in." value={currency} onChange={(v) => void save({ currency: v })}>
          <option value="">From where you live</option>
          {CURRENCIES.map(([code, name]) => (
            <option key={code} value={code}>
              {name} ({code})
            </option>
          ))}
        </Pick>
      </Rows>
      {known.length > 0 && <p className="ui-small px-1">What Promptly knows now: {known.join(", ")}.</p>}
    </>
  );
}

/** Units, clock and time zone, for every app. */
export function Language() {
  const { settings, save } = usePrefs();
  const here = detectedZone();
  const zone = settings.timezone ?? "";
  return (
    <Rows hint="Every app follows these. Inside an app you can still choose something else.">
      <Choice
        at="units"
        title="Units"
        detail={settings.units === "imperial" ? "Pounds, inches, miles, °F" : settings.units === "metric" ? "Kilos, centimetres, kilometres, °C" : undefined}
        value={settings.units ?? ("" as "metric")}
        onChange={(units) => void save({ units })}
        options={[
          { value: "metric", label: "Metric" },
          { value: "imperial", label: "Imperial" },
        ]}
      />
      <Choice
        at="clock"
        title="Clock"
        value={settings.clock ?? "auto"}
        onChange={(clock) => void save({ clock })}
        options={[
          { value: "auto", label: "Automatic" },
          { value: "12h", label: "2:30 pm" },
          { value: "24h", label: "14:30" },
        ]}
      />
      <Row at="timezone" title="Time zone" detail={zone && zone !== here ? `This device is in ${here.replace(/_/g, " ")}.` : undefined}>
        <span className="flex max-w-full flex-wrap items-center gap-1">
          {zone !== here && (
            <Button size="sm" variant="ghost" onClick={() => void save({ timezone: here })}>
              Use this device's
            </Button>
          )}
          <select aria-label="Time zone" className="ui-field set-select" value={zone} onChange={(e) => void save({ timezone: e.target.value })}>
            <option value="">Not set</option>
            {[...new Set([here, ...(zone ? [zone] : []), ...zones()])].map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </span>
      </Row>
    </Rows>
  );
}

/** What Health, Macros and Workout share. */
interface BodyData {
  sex: "female" | "male" | "intersex" | null;
  birth_date: string | null;
  birth_year: number | null;
  height_cm: number | null;
  weight_unit: "kg" | "lb" | null;
  length_unit: "cm" | "in" | null;
}

export function Body() {
  const qc = useQueryClient();
  const key = ["items", "body"];
  const { data: body, isError } = useQuery({ queryKey: key, queryFn: async () => (await apiClient.get<BodyData>("/items/body")).data });
  if (isError) return <Callout tone="danger">Couldn't load this. Try again in a moment.</Callout>;
  if (!body) return <SkeletonRows count={4} label="Loading" />;
  const inches = body.length_unit === "in";
  const put = async (change: Partial<BodyData>) => {
    // The server fills in what isn't sent, so both units always go along.
    const all = { weight_unit: body.weight_unit ?? "kg", length_unit: body.length_unit ?? "cm", ...change };
    qc.setQueryData(key, { ...body, ...all });
    try {
      qc.setQueryData(key, (await apiClient.put<BodyData>("/items/body", all)).data);
      return true;
    } catch (e) {
      qc.setQueryData(key, body);
      toast.error(apiErrorMessage(e, "Couldn't save that."));
      return false;
    }
  };
  const birth = body.birth_date ?? (body.birth_year ? String(body.birth_year) : "");
  return (
    <>
      <p className="ui-small px-1">Health, Macros and Workout count with these. Only you can see them.</p>
      <Rows>
        <Pick at="body-sex" title="Sex" value={body.sex ?? ""} onChange={(v) => v && void put({ sex: v as BodyData["sex"] })}>
          <option value="">Not set</option>
          <option value="female">Female</option>
          <option value="male">Male</option>
          <option value="intersex">Intersex</option>
        </Pick>
        <Words
          at="body-birth"
          title="Date of birth"
          detail="Only the year is fine too."
          value={birth}
          placeholder="1990-05-24"
          inputMode="numeric"
          onSave={(v) => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return put({ birth_date: v });
            if (/^\d{4}$/.test(v)) return put({ birth_year: Number(v) });
            toast.error("Write it like 1990-05-24, or only the year.");
            return false;
          }}
        />
        <Words
          at="body-height"
          title={`Height in ${inches ? "inches" : "centimetres"}`}
          value={body.height_cm == null ? "" : String(Math.round(inches ? body.height_cm / 2.54 : body.height_cm))}
          inputMode="decimal"
          onSave={(v) => {
            const h = Number(v.replace(",", "."));
            if (!(h > 0)) return false;
            return put({ height_cm: Math.round((inches ? h * 2.54 : h) * 10) / 10 });
          }}
        />
      </Rows>
      <More>
        <Rows title="Only for your body" hint="Everything else follows Units, under Units and time.">
          <Choice at="body-weight-unit" title="Weight in" value={body.weight_unit ?? "kg"} onChange={(weight_unit) => void put({ weight_unit })} options={[{ value: "kg", label: "Kilos" }, { value: "lb", label: "Pounds" }]} />
          <Choice at="body-length-unit" title="Lengths in" value={body.length_unit ?? "cm"} onChange={(length_unit) => void put({ length_unit })} options={[{ value: "cm", label: "Centimetres" }, { value: "in", label: "Inches" }]} />
        </Rows>
      </More>
    </>
  );
}

/** Bring things in, and take everything along. */
export function YourData() {
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const { blob, filename } = await chatApi.exportAllConversations();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't export your chats."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Rows title="Chats">
        <Row at="import-chats" title="Bring chats in" detail="From a ChatGPT or Claude export, another Promptly, or a Markdown file. Chats that are here already are skipped.">
          <Button size="sm" leftIcon={<Upload className="h-4 w-4" />} onClick={() => setImporting(true)}>
            Choose a file
          </Button>
        </Row>
        <Row at="export-chats" title="Take your chats along" detail="All of them in one file, which Promptly can read again.">
          <Button size="sm" loading={busy} leftIcon={<Download className="h-4 w-4" />} onClick={() => void download()}>
            Download
          </Button>
        </Row>
      </Rows>
      <Rows title="Files and photos">
        <Go at="import-files" to="/files/import" title="Bring in, or take along" detail="From Google Takeout, a folder or Apple" />
      </Rows>
      <ImportConversationsModal open={importing} onClose={() => setImporting(false)} />
    </>
  );
}

/** People you've blocked. You block somebody from their page, or your talk with them. */
export function Blocked() {
  const qc = useQueryClient();
  const { data: people = [], isLoading, isError } = useQuery({ queryKey: BLOCKED_KEY, queryFn: peopleHubApi.listBlocked });
  const [busy, setBusy] = useState<string | null>(null);
  if (isLoading) return <SkeletonRows count={3} label="Loading" />;
  if (isError) return <Callout tone="danger">Couldn't load the list. Try again in a moment.</Callout>;
  if (!people.length) return <EmptyState title="Nobody is blocked" description="You can block somebody from their page, or from your messages with them." />;
  return (
    <>
      <p className="ui-small px-1">You can't message each other, and you hear nothing of what they do. In a space you are both in, you still see each other. They aren't told.</p>
      <List label="Blocked people">
        {people.map((p) => (
          <ListRow
            key={p.id}
            leading={<PersonFace user={p} size={32} />}
            title={p.username}
            subtitle={`Since ${new Date(p.blocked_at).toLocaleDateString(undefined, { dateStyle: "medium" })}`}
            action={
              <Button
                size="sm"
                variant="ghost"
                loading={busy === p.id}
                aria-label={`Unblock ${p.username}`}
                onClick={async () => {
                  setBusy(p.id);
                  await unblockPerson(qc, p);
                  setBusy(null);
                }}
              >
                Unblock
              </Button>
            }
          />
        ))}
      </List>
    </>
  );
}
