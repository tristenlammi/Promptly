import { cn } from "@/utils/cn";

import { UserAvatar } from "./UserAvatar";

export interface Face {
  id: string;
  name: string;
  avatarUrl?: string | null;
  color?: string | null;
}

/** A few faces, one over the other: who shares this. Read out as their names. */
export function People({ people, max = 3, size = 28, className }: { people: Face[]; max?: number; size?: number; className?: string }) {
  if (!people.length) return null;
  const shown = people.length > max + 1 ? people.slice(0, max) : people;
  const rest = people.length - shown.length;
  return (
    <span role="img" aria-label={people.map((p) => p.name).join(", ")} title={people.map((p) => p.name).join(", ")} className={cn("ui-people", className)}>
      {shown.map((p) => (
        <UserAvatar key={p.id} name={p.name} userId={p.id} avatarUrl={p.avatarUrl} color={p.color} size={size} title="" />
      ))}
      {rest > 0 && (
        <span className="ui-people-more" style={{ width: size, height: size }}>
          +{rest}
        </span>
      )}
    </span>
  );
}
