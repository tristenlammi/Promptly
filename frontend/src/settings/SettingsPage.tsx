import { ChevronRight } from "lucide-react";
import { Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";

import { EmptyState } from "@/components/shared/EmptyState";
import { SearchField } from "@/components/shared/Field";
import { List, ListRow } from "@/components/shared/ListRow";
import { ListDetail } from "@/components/shared/ListDetail";
import { PageHeader } from "@/components/shared/PageHeader";
import { Section } from "@/components/shared/Section";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/utils/cn";

import { addressOf, findSettings, SECTIONS, type Page, type SectionDef } from "./all";
import { useFindOnPage } from "./find";
import { PAGES } from "./pages";
import "./settings.css";

/** Everything there is to set: you, the apps, the browser, Projects and (for an admin) the server. */
export function SettingsPage() {
  const phone = useIsMobile();
  const navigate = useNavigate();
  const admin = useAuthStore((s) => s.user?.role === "admin");
  const { section: asked, page: askedPage = "" } = useParams<{ section?: string; page?: string }>();
  const mine = useMemo(() => SECTIONS.filter((s) => !s.admin || admin), [admin]);
  // On a computer something always stands beside the list.
  const section = asked ? mine.find((s) => s.id === asked) : phone ? undefined : mine[0];
  const page = section?.pages.find((p) => p.id === askedPage);

  if (asked && !section) return <Navigate to="/settings" replace />;
  if (section && !page) return <Navigate to={addressOf(section.id)} replace />;
  return (
    <ListDetail
      label="Settings"
      detailLabel={page?.name}
      listWidth="272px"
      open={!!section}
      onBack={() => navigate(page?.id && section ? addressOf(section.id) : "/settings")}
      list={<Index sections={mine} admin={admin} phone={phone} section={section} page={page} />}
      detail={section && page ? <OnePage key={`${section.id}/${page.id}`} section={section} page={page} phone={phone} /> : null}
    />
  );
}

/** The list, with a search that finds a single setting. */
function Index({ sections, admin, phone, section, page }: { sections: SectionDef[]; admin: boolean; phone: boolean; section?: SectionDef; page?: Page }) {
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const found = useMemo(() => findSettings(query, { admin }), [query, admin]);
  const results = useRef<HTMLDivElement>(null);
  const asking = query.trim().length > 0;
  // The open page is in sight, also far down a long list.
  const here = useRef<HTMLDivElement>(null);
  useEffect(() => {
    here.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [section?.id, page?.id]);

  const move = (e: KeyboardEvent, by: number) => {
    const links = [...(results.current?.querySelectorAll<HTMLElement>("a") ?? [])];
    const at = links.indexOf(document.activeElement as HTMLElement);
    const next = links[at + by];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <div ref={here} className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 bg-[var(--on,var(--bg))]">
        <PageHeader title="Settings" />
        <div className="px-3 pb-2">
          <SearchField
            label="Search in settings"
            placeholder="Search"
            value={query}
            onChange={setQuery}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") move(e, 1);
              if (e.key === "Enter" && found[0]) {
                e.preventDefault();
                navigate(found[0].to);
              }
            }}
          />
        </div>
      </div>
      <div className={cn("flex flex-col px-3 pb-6", phone ? "gap-4 pt-1" : "gap-0.5")}>
        {asking ? (
          <div
            ref={results}
            role="group"
            aria-label="Found"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") move(e, 1);
              if (e.key === "ArrowUp") move(e, -1);
            }}
          >
            {found.map((f) => (
              <ListRow key={f.to} to={f.to} title={f.name} subtitle={f.where} leading={phone ? <f.icon className="h-5 w-5" /> : undefined} />
            ))}
            {!found.length && <EmptyState compact title="No such setting" description="Try another word for it." />}
            <p role="status" className="sr-only">
              {found.length} found
            </p>
          </div>
        ) : phone ? (
          <List label="Settings">
            {sections.map((s) => (
              <ListRow key={s.id} to={addressOf(s.id)} title={s.name} leading={<s.icon className="h-5 w-5" />} trailing={<ChevronRight className="h-4 w-4" aria-hidden />} />
            ))}
          </List>
        ) : (
          sections.map((s) => {
            const open = s.id === section?.id;
            return (
              <div key={s.id}>
                <ListRow to={addressOf(s.id)} title={s.name} leading={<s.icon className="h-[18px] w-[18px]" />} selected={open && !page?.id} />
                {open && s.pages.length > 1 && (
                  <div className="motion-fade-in pb-1 pl-[30px]">
                    {s.pages.map(
                      (p) =>
                        (p.id || p.name !== s.name) && (
                          <div key={p.id}>
                            {p.group && <p className="ui-small px-3 pb-0.5 pt-2.5 font-medium">{p.group}</p>}
                            <ListRow className="set-sub" to={addressOf(s.id, p.id)} title={p.name} selected={p.id === page?.id && !!p.id} />
                          </div>
                        ),
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/** One page of settings. On a phone a section's own page also leads to its others. */
function OnePage({ section, page, phone }: { section: SectionDef; page: Page; phone: boolean }) {
  const top = useRef<HTMLDivElement>(null);
  const Body = PAGES[`${section.id}/${page.id}`];
  useEffect(() => {
    const scroller = top.current?.parentElement;
    if (scroller) scroller.scrollTop = 0;
  }, []);
  useFindOnPage(`${section.id}/${page.id}`);
  const others = page.id === "" && phone ? section.pages.filter((p) => p.id) : [];
  // Under their small headings.
  const groups = others.reduce<{ name?: string; pages: Page[] }[]>((all, p) => {
    if (p.group || !all.length) all.push({ name: p.group, pages: [] });
    all[all.length - 1].pages.push(p);
    return all;
  }, []);
  return (
    <div ref={top}>
      <PageHeader title={phone && !page.id ? section.name : page.name} />
      <div className={cn("mx-auto flex w-full flex-col gap-7 px-4 pb-10 pt-3 sm:px-6", page.wide ? "max-w-5xl" : "max-w-[680px]")}>
        {Body && (
          <Suspense fallback={<SkeletonRows count={6} label="Loading" />}>
            <Body />
          </Suspense>
        )}
        {groups.map((g, i) => (
          <Section key={i} title={g.name}>
            <List label={g.name}>
              {g.pages.map((p) => (
                <ListRow key={p.id} to={addressOf(section.id, p.id)} title={p.name} subtitle={p.second} trailing={<ChevronRight className="h-4 w-4" aria-hidden />} />
              ))}
            </List>
          </Section>
        ))}
      </div>
    </div>
  );
}
