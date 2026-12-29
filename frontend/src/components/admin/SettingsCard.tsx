import type { ReactNode } from "react";

import { Section } from "@/components/shared/Section";

/**
 * A part of a server page that isn't a list of rows: a form with its own
 * Save, a table, a state. Its name above, like every ``Section``.
 */
export function SettingsCard({ title, headerExtra, footer, children }: { title: string; icon?: ReactNode; headerExtra?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <Section title={title} action={headerExtra}>
      <div className="ui-card p-4">{children}</div>
      {footer && <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>}
    </Section>
  );
}
