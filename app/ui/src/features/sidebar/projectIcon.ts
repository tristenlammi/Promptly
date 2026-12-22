import { useEffect, useState } from "react";
import { call } from "@/lib/engine";
import type { Project } from "@/protocol";

/** The pictures read so far, by project and version: a new version is another picture. */
const pictures = new Map<string, Promise<string | null>>();

function read(projectId: string, key: string): Promise<string | null> {
  const known = pictures.get(key);
  if (known) return known;
  const asked = call("projects.icon", { project_id: projectId }).then((r) => r.data ?? null);
  pictures.set(key, asked);
  // Asked again the next time it is shown.
  asked.catch(() => pictures.delete(key));
  if (pictures.size > 100) pictures.delete(pictures.keys().next().value!);
  return asked;
}

/** A project's own icon as an address for an `<img>`; null while it is read, or when it has none. */
export function useProjectIcon(project: Pick<Project, "id" | "icon">): string | null {
  const key = project.icon ? `${project.id} ${project.icon}` : null;
  const [shown, setShown] = useState<{ key: string; data: string | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    read(project.id, key).then(
      (data) => live && setShown({ key, data }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [project.id, key]);
  // While a changed icon is read, the one before stays.
  return key && shown?.key.startsWith(`${project.id} `) ? shown.data : null;
}
