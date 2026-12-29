/* The server's pages, for admins: one piece of code that nobody else loads.
 * None of them shows what another person keeps here. */
import { AnalyticsPanel } from "@/components/admin/AnalyticsPanel";
import { CostSettingsPanel } from "@/components/admin/CostSettingsPanel";
import { Section } from "@/components/shared/Section";

export { AuditLogPanel as Changes } from "@/components/admin/AuditLogPanel";
export { BackupsPanel as Backups } from "@/components/admin/BackupsPanel";
export { CallsPanel as Calls } from "@/components/admin/CallsPanel";
export { ConsolePanel as Log } from "@/components/admin/ConsolePanel";
export { FeedbackPanel as Feedback } from "@/components/admin/FeedbackPanel";
export { FormsAdminPanel as Forms } from "@/components/admin/FormsAdminPanel";
export { GroupsPanel as Groups } from "@/components/admin/GroupsPanel";
export { HomePanel as Home } from "@/components/admin/HomePanel";
export { McpConnectorsPanel as Connectors } from "@/components/admin/McpConnectorsPanel";
export { ModelsPanel as Models } from "@/components/admin/ModelsPanel";
export { PasswordsPanel as Passwords } from "@/components/admin/PasswordsPanel";
export { PorchPanel as Porch } from "@/components/admin/PorchPanel";
export { RoomsPanel as Rooms } from "@/components/admin/RoomsPanel";
export { SearchProvidersPanel as Search } from "@/components/admin/SearchProvidersPanel";
export { SetupPanel as Setup } from "@/components/admin/SetupPanel";
export { StoragePanel as Storage } from "@/components/admin/StoragePanel";
export { TalkAdminPanel as Talk } from "@/components/admin/TalkAdminPanel";
export { UsersPanel as People } from "@/components/admin/UsersPanel";
export { Address } from "./Address";
export { Limits } from "./Limits";
export { Maps } from "./Maps";
export { SigningIn } from "./SigningIn";

/** What was used, and what it costs. */
export function Costs() {
  return (
    <>
      <AnalyticsPanel />
      <Section title="Prices">
        <CostSettingsPanel />
      </Section>
    </>
  );
}
