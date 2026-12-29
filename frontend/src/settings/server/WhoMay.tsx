import { Link } from "react-router-dom";

import { CheckRow } from "@/components/shared/CheckRow";

import { Choice, Row } from "../parts";

/** Everybody, or only people in some groups. The same question for every app that asks it. */
export function WhoMay({
  at,
  title = "Who can use it",
  detail,
  everyone,
  picked,
  groups,
  disabled,
  note,
  onEveryone,
  onSome,
  onPick,
}: {
  at: string;
  title?: string;
  detail?: string;
  everyone: boolean;
  picked: string[];
  groups: { id: string; name: string; people: number }[] | undefined;
  disabled?: boolean;
  /** Under the groups: what it means now. */
  note?: string;
  onEveryone: () => void;
  onSome: () => void;
  onPick: (ids: string[]) => void;
}) {
  return (
    <>
      <Choice
        at={at}
        title={title}
        detail={detail}
        value={everyone ? "all" : "some"}
        onChange={(v) => (v === "all" ? onEveryone() : onSome())}
        options={[
          { value: "all", label: "Everybody", disabled },
          { value: "some", label: "Some groups", disabled },
        ]}
      />
      {!everyone &&
        (groups && !groups.length ? (
          <Row
            title="There are no groups yet"
            detail={
              <Link to="/settings/server/groups" className="underline">
                Make one under Groups
              </Link>
            }
          />
        ) : (
          groups?.map((g) => (
            <CheckRow
              key={g.id}
              plain
              title={g.name}
              detail={`${g.people} ${g.people === 1 ? "person" : "people"}`}
              done={picked.includes(g.id)}
              disabled={disabled}
              onChange={(on) => onPick(on ? [...picked, g.id] : picked.filter((x) => x !== g.id))}
            />
          ))
        ))}
      {!everyone && !!groups?.length && note && <p className="ui-small px-3 py-2">{note}</p>}
    </>
  );
}
