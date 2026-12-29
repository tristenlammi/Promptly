import { useQuery } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { useMemo } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";

import { peopleHubApi, type PersonPage, type PersonRef } from "@/api/peopleHub";
import { PageHeader } from "@/components/shared/PageHeader";
import { EmptyState } from "@/components/shared/EmptyState";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { itemsApi } from "@/items/api";
import { blankContact, homeCountry } from "@/items/kinds/contacts/model";
import { contactPath } from "@/items/kinds/contacts/photosLink";
import { PersonView } from "@/items/kinds/contacts/PersonView";
import { splitName } from "@/items/kinds/contacts/readPerson";
import type { Contact } from "@/items/kinds/contacts/types";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

/** Which person the URL names: /people/u/<user>, /people/c/<file>/<contact>, /people/p/<photos person>. */
function usePersonRef(): PersonRef | null {
  const { kind, a, b } = useParams();
  return useMemo(() => {
    if (kind === "u" && a) return { kind: "u", userId: a };
    if (kind === "c" && a && b) return { kind: "c", fileId: a, contactId: b };
    if (kind === "p" && a) return { kind: "p", personId: a };
    return null;
  }, [kind, a, b]);
}

/** What is known of somebody who isn't in your contacts, as one. */
export function guestContact(p: PersonPage): Contact {
  return {
    ...blankContact({ created_at: "", updated_at: "" }),
    ...splitName(p.name),
    // The same colour as elsewhere: from who they are, not from this visit.
    id: p.user?.id ?? p.photo_person_id ?? "guest",
    relation: p.label ?? "",
    promptly_user_id: p.user?.id ?? "",
    promptly_username: p.user?.username ?? "",
  };
}

/**
 * ``/people/…``: the way from any app to somebody's one page. In your
 * contacts, that page is there; an account or a face you haven't added has
 * the same page here, without anything to write on it, and a button that
 * adds them.
 */
export function PersonHubPage() {
  const ref = usePersonRef();
  const navigate = useNavigate();
  const phone = useIsMobile();
  const settings = useAuthStore((s) => s.user?.settings) as Record<string, unknown> | undefined;
  const { data: p, isLoading, error } = useQuery({
    queryKey: ["people-hub", "person", ref],
    queryFn: () => peopleHubApi.get(ref!),
    enabled: !!ref,
    staleTime: 30_000,
    retry: 1,
  });
  const guest = useMemo(() => (p ? guestContact(p) : null), [p]);
  const back = () => ((window.history.state as { idx?: number } | null)?.idx ? navigate(-1) : navigate("/today"));

  if (p?.contact) return <Navigate replace to={contactPath(p.contact.file_id, p.contact.contact_id)} />;

  const toContacts = async (state: Record<string, unknown>) => {
    try {
      const { file_id } = await itemsApi.openApp("contacts");
      navigate(`/apps/contacts/${file_id}`, { state });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't open Contacts."));
    }
  };

  if (!p || !guest || !ref)
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--sheet)]">
        <PageHeader title="Contacts" onBack={back} />
        {isLoading ? (
          <SkeletonRows count={6} />
        ) : (
          <EmptyState icon={<UserRound className="h-5 w-5" />} title="We couldn’t find this person" description={apiErrorMessage(error, "They may have been removed, or this link isn’t yours.")} />
        )}
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="ct" data-alone={!phone || undefined}>
        <section className="ct-pane" aria-label={p.name}>
          <PersonView
            book={null}
            c={guest}
            pref={ref}
            guest
            country={homeCountry(undefined, settings)}
            onBack={back}
            ask={() => undefined}
            onAdd={() => void toContacts({ add: { first: guest.first, last: guest.last, ...(p.user ? { promptly_user_id: p.user.id, promptly_username: p.user.username } : {}), ...(p.label ? { relation: p.label } : {}) } })}
          />
        </section>
      </div>
    </div>
  );
}
