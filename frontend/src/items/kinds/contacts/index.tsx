import { Contact as ContactIcon } from "lucide-react";

import type { ItemModule } from "@/items/types";

import { ContactsPage } from "./ContactsPage";
import { csvSelfCheck } from "./csv";
import { withPhotosLinks } from "./photosLink";
import type { ContactsData } from "./types";
import { vcardSelfCheck } from "./vcard";

/*
 * Contacts: the people you know and one page for each of them. The page
 * draws its own top (``bare``), and knows which contacts are someone in
 * your Photos: their face stands in for a missing photo.
 */

if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__contactsSelfCheck = () => [...vcardSelfCheck(), ...csvSelfCheck()];
}

const module: ItemModule<ContactsData> = {
  kind: "contacts",
  icon: ContactIcon,
  bare: true,
  tabs: [{ id: "people", label: "Contacts", icon: ContactIcon, View: withPhotosLinks(ContactsPage) }],
};

export default module;
