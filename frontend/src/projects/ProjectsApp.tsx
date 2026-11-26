import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useNavigate } from "react-router-dom";

import { modelsApi } from "@/api/models";
import { projectsApi, type Computer, type ConnectRequest, type Project } from "@/api/projects";
import { TopNav } from "@/components/layout/TopNav";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { AgentPage } from "./AgentPage";
import { useFolderPick } from "./pick";
import { ProjectPage } from "./ProjectPage";
import { tabTitle } from "./decisions";
import { ComputerList, ConnectForm, draftUsesDocker, NewProjectForm, NotAvailable, ProjectList, type NewProjectDraft } from "./views";
import { dollarsToMicros, nameFromFolder, tidyCode } from "./words";

/**
 * Projects (``/projects``): a model works in one folder on one of your own
 * computers, through Promptly Desktop on that computer.
 *
 * Here so far: your projects, connecting a computer (it shows a code, you
 * type it here and allow it), and making a project (computer, folder chosen
 * on that computer, name, and a budget, which is needed), and working in
 * one (``ProjectPage``): the conversation with the agent, its steps live,
 * the check, what changed, the budget, and rewind.
 *
 * Admin accounts only for now, and only once an admin has turned it on: the
 * server decides (``/api/projects/available``), and everyone else sees
 * neither the tile nor anything on this page.
 */

const AVAILABLE = ["projects", "available"];
const LIST = ["projects", "list"];
const COMPUTERS = ["projects", "computers"];

const page = "mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-4 pb-24 md:px-6";

function Back() {
  return (
    <Link to="/projects" className="inline-flex items-center gap-1.5 self-start text-sm text-[var(--text-muted)] hover:text-[var(--text)]">
      <ArrowLeft className="h-4 w-4" /> Projects
    </Link>
  );
}

function useComputers() {
  // Asked again every few seconds: a computer comes and goes.
  return useQuery({ queryKey: COMPUTERS, queryFn: projectsApi.computers, refetchInterval: 5000 });
}

export function ProjectsApp() {
  const { data: on, isLoading } = useQuery({ queryKey: AVAILABLE, queryFn: projectsApi.available, staleTime: 5 * 60_000 });
  if (isLoading) {
    return (
      <>
        <TopNav title="Projects" />
        <div className={page}>
          <Skeleton className="h-28 rounded-2xl" />
          <Skeleton className="h-28 rounded-2xl" />
        </div>
      </>
    );
  }
  if (on !== true) {
    return (
      <>
        <TopNav title="Projects" />
        <div className={page}>
          <NotAvailable />
        </div>
      </>
    );
  }
  return (
    <Routes>
      <Route index element={<ListPage />} />
      <Route path="connect" element={<ConnectPage />} />
      <Route path="new" element={<NewProjectPage />} />
      <Route path="p/:id/agent/:agentId" element={<AgentPage />} />
      <Route path="p/:id" element={<ProjectPage />} />
      <Route path="p/:id/:threadId" element={<ProjectPage />} />
      <Route path="*" element={<Navigate to="/projects" replace />} />
    </Routes>
  );
}

function ListPage() {
  const qc = useQueryClient();
  const go = useNavigate();
  const projects = useQuery({ queryKey: LIST, queryFn: projectsApi.list, refetchInterval: 10_000 });
  // Decisions waiting in any project are counted in the browser tab.
  const waiting = (projects.data ?? []).reduce((n, p) => n + (p.open_decisions ?? 0), 0);
  useEffect(() => {
    const before = document.title;
    document.title = tabTitle("Projects", waiting);
    return () => {
      document.title = before;
    };
  }, [waiting]);
  const computers = useComputers();
  const remove = useMutation({
    mutationFn: (p: Project) => projectsApi.remove(p.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: LIST }),
    onError: (e) => toast.error(apiErrorMessage(e, "That project couldn't be deleted. Try again.")),
  });
  const askRemove = async (p: Project) => {
    const ok = await confirm({
      title: `Delete ${p.name}?`,
      message: "Promptly forgets this project and its history. The folder on your computer, and everything in it, stays exactly as it is.",
      confirmLabel: "Delete project",
      danger: true,
    });
    if (ok) remove.mutate(p);
  };
  const have = (computers.data?.length ?? 0) > 0;
  return (
    <>
      <TopNav
        title="Projects"
        actions={
          have && (
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => go("/projects/connect")}>
                Computers
              </Button>
              <Button size="sm" variant="primary" onClick={() => go("/projects/new")} leftIcon={<Plus className="h-3.5 w-3.5" />}>
                New project
              </Button>
            </div>
          )
        }
      />
      <div className={page}>
        {projects.isLoading || computers.isLoading ? (
          <Skeleton className="h-28 rounded-2xl" />
        ) : projects.isError || computers.isError ? (
          <p role="alert" className="text-sm text-[var(--text-muted)]">
            Your projects couldn't be loaded.{" "}
            <button type="button" className="font-medium text-[var(--accent-text,var(--accent))] hover:underline" onClick={() => void projects.refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <ProjectList
            projects={projects.data ?? []}
            computers={computers.data ?? []}
            onNew={() => go("/projects/new")}
            onConnect={() => go("/projects/connect")}
            onRemove={(p) => void askRemove(p)}
          />
        )}
      </div>
    </>
  );
}

function ConnectPage() {
  const qc = useQueryClient();
  const computers = useComputers();
  const [code, setCode] = useState("");
  const [found, setFound] = useState<ConnectRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = () => {
    setError(null);
  };
  const lookUp = useMutation({
    mutationFn: () => projectsApi.lookUpCode(code),
    onMutate: start,
    onSuccess: (row) => {
      if (row.status === "pending") setFound(row);
      else setError("That code was already used. Ask the computer for a new one.");
    },
    onError: (e) => setError(apiErrorMessage(e, "That code didn't work. Check it and try again.")),
  });
  const done = (said: string) => {
    setFound(null);
    setCode("");
    toast.success(said);
    void qc.invalidateQueries({ queryKey: COMPUTERS });
  };
  const allow = useMutation({
    mutationFn: () => projectsApi.allow(code),
    onMutate: start,
    onSuccess: () => done(`${found?.name ?? "The computer"} is allowed. It connects by itself in a moment.`),
    onError: (e) => setError(apiErrorMessage(e, "That didn't work. Try again.")),
  });
  const refuse = useMutation({
    mutationFn: () => projectsApi.refuse(code),
    onMutate: start,
    onSuccess: () => done("Not allowed. Nothing was connected."),
    onError: (e) => setError(apiErrorMessage(e, "That didn't work. Try again.")),
  });
  const removeOne = useMutation({
    mutationFn: (c: Computer) => projectsApi.removeComputer(c.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: COMPUTERS });
      void qc.invalidateQueries({ queryKey: LIST });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "That computer couldn't be removed. Try again.")),
  });
  const askRemove = async (c: Computer) => {
    const ok = await confirm({
      title: `Remove ${c.name}?`,
      message: "It is cut off from Promptly at once and can't connect again until you connect it afresh. Its projects stay in your list without a computer. Nothing on the computer is deleted.",
      confirmLabel: "Remove computer",
      danger: true,
    });
    if (ok) removeOne.mutate(c);
  };
  return (
    <>
      <TopNav title="Connect this computer" />
      <div className={page}>
        <Back />
        <ConnectForm
          code={code}
          onCode={(typed) => {
            setCode(tidyCode(typed));
            setError(null);
          }}
          found={found}
          busy={lookUp.isPending || allow.isPending || refuse.isPending}
          error={error}
          onLookUp={() => lookUp.mutate()}
          onAllow={() => allow.mutate()}
          onRefuse={() => refuse.mutate()}
        />
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-[var(--text)]">Your computers</h2>
          {computers.isLoading ? <Skeleton className="h-14 rounded-2xl" /> : <ComputerList computers={computers.data ?? []} onRemove={(c) => void askRemove(c)} />}
        </section>
      </div>
    </>
  );
}

function NewProjectPage() {
  const qc = useQueryClient();
  const go = useNavigate();
  const computers = useComputers();
  const [draft, setDraft] = useState<NewProjectDraft>({ computerId: "", folder: null, name: "", budget: "", model: "" });
  const [error, setError] = useState<string | null>(null);
  const models = useQuery({ queryKey: ["projects", "models"], queryFn: modelsApi.available, staleTime: 60_000 });
  const usable = (models.data ?? []).filter((m) => !m.is_custom && !m.supports_image_output);
  const chosen = (() => {
    const [provider_id, ...rest] = (draft.model ?? "").split("|");
    return provider_id && rest.length ? { provider_id, model_id: rest.join("|") } : null;
  })();
  // The smallest budget depends on the model's price; the server works it out and says why.
  const floor = useQuery({ queryKey: ["projects", "budget-floor", draft.model ?? ""], queryFn: () => projectsApi.budgetFloor(chosen), staleTime: 60_000, retry: false });
  const list = computers.data;
  // Start on a connected computer, if there is one.
  useEffect(() => {
    if (!list || list.length === 0) return;
    setDraft((d) => (list.some((c) => c.id === d.computerId) ? d : { ...d, computerId: (list.find((c) => c.online) ?? list[0]).id, folder: null }));
  }, [list]);

  // The folder window opens on the computer. Nothing here waits on one long request:
  // a folder chosen there late (minutes later) is still picked up.
  const pick = useFolderPick(draft.computerId, list?.find((c) => c.id === draft.computerId)?.online === true, (folder) =>
    setDraft((d) => ({ ...d, folder, name: d.name.trim() ? d.name : nameFromFolder(folder.name) }))
  );
  // Docker files at the top of the chosen folder: Docker is then offered (never switched on by itself).
  const folderId = draft.folder?.id ?? "";
  const dockerFiles = useQuery({
    queryKey: ["projects", "docker-files", draft.computerId, folderId],
    queryFn: () => projectsApi.folderDockerFiles(draft.computerId, folderId),
    enabled: !!draft.computerId && !!folderId,
    staleTime: 60_000,
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => {
      const budget = dollarsToMicros(draft.budget);
      if (!draft.folder || budget === null) throw new Error("not ready");
      return projectsApi.create({
        name: draft.name.trim(),
        runner_id: draft.computerId,
        folder_id: draft.folder.id,
        budget_micros: budget,
        ...(chosen ? { model: chosen } : {}),
        ...(draftUsesDocker(draft, list ?? []) ? { uses_docker: true } : {}),
      });
    },
    onMutate: () => setError(null),
    onSuccess: (made) => {
      void qc.invalidateQueries({ queryKey: LIST });
      toast.success(`${made.name} is ready.`);
      go(`/projects/p/${made.id}`);
    },
    onError: (e) => setError(apiErrorMessage(e, "The project couldn't be made. Try again.")),
  });
  return (
    <>
      <TopNav title="New project" />
      <div className={page}>
        <Back />
        {computers.isLoading ? (
          <Skeleton className="h-40 rounded-2xl" />
        ) : (
          <NewProjectForm
            computers={list ?? []}
            draft={draft}
            onChange={(next) => {
              setDraft((d) => ({ ...d, ...next }));
              setError(null);
            }}
            picking={pick.waiting}
            pickStarting={pick.starting}
            pickMinutes={pick.minutes}
            knownFolders={pick.known}
            onCancelPick={pick.cancel}
            onUseFolder={(folder) => setDraft((d) => ({ ...d, folder, name: d.name.trim() ? d.name : nameFromFolder(folder.name) }))}
            saving={create.isPending}
            error={error ?? pick.error}
            onPick={() => {
              setError(null);
              pick.start();
            }}
            onCreate={() => create.mutate()}
            onConnect={() => go("/projects/connect")}
            models={usable.map((m) => ({ key: `${m.provider_id}|${m.model_id}`, label: `${m.display_name} (${m.provider_name})` }))}
            hasCustomModels={(models.data ?? []).some((m) => m.is_custom)}
            floor={floor.data ?? null}
            dockerFiles={dockerFiles.data ?? []}
          />
        )}
      </div>
    </>
  );
}
