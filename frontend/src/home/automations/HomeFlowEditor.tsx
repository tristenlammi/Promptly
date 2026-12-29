import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Hourglass, KeyRound, Lightbulb, Loader2, Music, Play, Plus, Power, Split, Trash2, Zap } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";

import type { Home } from "@/api/home";
import { homeAutomationsApi, type FlowGraph, type FlowNode, type HomeAutomation } from "@/api/homeAutomations";
import { confirm } from "@/components/shared/ConfirmDialog";
import { toast } from "@/store/toastStore";
import { useThemeStore } from "@/store/themeStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { useDo } from "../act";
import { Toggle } from "../controls/parts";
import { iconOf } from "../icons";
import { ByVoice } from "./ByVoice";
import { tidy } from "./layout";
import { Phrases } from "./Phrases";
import { StepForm } from "./StepForm";
import { goneFrom, isCheck, newStep, opensSomething, runWords, STEP_KINDS, stepWords, type StepKind } from "./steps";
import { AUTOMATIONS_KEY, useAutomations } from "./useAutomations";

/**
 * The flow editor for one home automation. A "When…" at the top, then the
 * steps it does, joined top to bottom. A check ("only if…") has two ways
 * out: Yes and No. The same node graph and engine as every other automation
 * in Promptly, with only the steps a home needs.
 *
 * Left: what to say to run it, first, then its name and how its last runs
 * went. A flow that unlocks or opens something is saved with the home's PIN,
 * and is only started by voice once that was allowed too (``ByVoice``).
 * Middle: the flow. Right: the step that's picked.
 */

const HomeContext = createContext<Home | undefined>(undefined);

const ICONS: Record<string, typeof Zap> = {
  "trigger.manual": Zap,
  "trigger.schedule": Clock,
  "trigger.home_state": Zap,
  "home.device": Power,
  "home.lights": Lightbulb,
  "home.music": Music,
  "flow.delay": Hourglass,
  "control.home_state": Split,
  "control.time": Split,
};

function StepNode({ id, type, data, selected }: NodeProps) {
  const home = useContext(HomeContext);
  const node = { id, type: type ?? "", position: { x: 0, y: 0 }, data: data as Record<string, unknown> };
  const words = stepWords(node, home);
  const gone = goneFrom(node, home) !== null;
  const it = home?.entities.find((e) => e.id === data.entity && e.box_id === data.box);
  const Icon = it && type === "home.device" ? iconOf(it) : (ICONS[type ?? ""] ?? Power);
  const start = (type ?? "").startsWith("trigger.");
  const check = isCheck(type);
  const dot = "!h-3 !w-3 !border-2 !border-[var(--bg)] !bg-[var(--text-muted)]";
  return (
    <div className={cn("hm hm-step", start && "start", selected && "picked", (words.unset || gone) && "unset")}>
      {!start && <Handle type="target" position={Position.Top} className={dot} />}
      <div className="flex items-center gap-3">
        <span className="hm-ic"><Icon width={18} height={18} aria-hidden /></span>
        <div className="min-w-0">
          <p className="hm-muted text-[13px]">{words.title}</p>
          <p className={cn("font-medium leading-snug", words.unset && "text-[var(--warning-text)]")}>{words.line}</p>
          {gone && <p className="text-[13px] text-[var(--warning-text)]">Not in this home any more</p>}
        </div>
        {type === "home.device" && opensSomething(it, data.action) && <KeyRound className="ml-auto h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-label="Allowed with the home's PIN" />}
      </div>
      {check ? (
        <>
          <div className="hm-muted mt-1.5 flex justify-between px-7 text-[13px] font-medium"><span>Yes</span><span>No</span></div>
          <Handle id="true" type="source" position={Position.Bottom} style={{ left: "22%" }} className={dot} />
          <Handle id="false" type="source" position={Position.Bottom} style={{ left: "78%" }} className={dot} />
        </>
      ) : (
        <Handle type="source" position={Position.Bottom} className={dot} />
      )}
    </div>
  );
}

const nodeTypes = Object.fromEntries(Object.keys(ICONS).map((k) => [k, StepNode]));

function toCanvas(graph: FlowGraph): { nodes: Node[]; edges: Edge[] } {
  return {
    nodes: graph.nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: n.data ?? {} })),
    edges: graph.edges.map((e, i) => edgeOf(e.source, e.target, e.source_handle ?? null, i)),
  };
}

function edgeOf(source: string, target: string, handle: string | null, n = 0): Edge {
  return {
    id: `e_${source}_${handle ?? "out"}_${target}_${n}`,
    source,
    target,
    sourceHandle: handle,
    label: handle === "true" ? "Yes" : handle === "false" ? "No" : undefined,
    style: { strokeWidth: 2 },
  };
}

function fromCanvas(nodes: Node[], edges: Edge[]): FlowGraph {
  return {
    version: 1,
    mode: "advanced",
    nodes: nodes.map((n) => ({ id: n.id, type: n.type ?? "", position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data: (n.data ?? {}) as Record<string, unknown> })),
    edges: edges.map((e) => ({ source: e.source, target: e.target, source_handle: e.sourceHandle ?? null })),
  };
}

export function HomeFlowEditor({ home, automation, onDirtyChange }: { home: Home; automation: HomeAutomation; onDirtyChange?: (dirty: boolean) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const colorMode = useThemeStore((s) => s.resolved());
  const flow = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const start = useMemo(() => toCanvas(automation.graph ?? { version: 1, mode: "advanced", nodes: [], edges: [] }), [automation.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(start.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(start.edges);
  const [name, setName] = useState(automation.name);
  const [phrases, setPhrases] = useState<string[]>(automation.phrases);
  const [enabled, setEnabled] = useState(automation.enabled);
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const canEdit = automation.can_edit;
  const { careful } = useDo();
  const autos = useAutomations(home);
  const key = ["home", "automation", home.id, automation.id];

  const runs = useQuery({ queryKey: [...key, "runs"], queryFn: () => homeAutomationsApi.runs(home.id, automation.id) });

  const touch = () => {
    setDirty(true);
    setProblem(null);
  };
  // The buttons lie over the top of the flow, in two rows on a phone: the first step goes under them, not behind.
  const buttons = useRef<HTMLDivElement | null>(null);
  const fit = (wait = 30) => window.setTimeout(() => flow.current?.fitView({ padding: { top: `${(buttons.current?.offsetHeight ?? 48) + 28}px`, x: 0.3, bottom: 0.3 }, duration: 200, maxZoom: 1 }), wait);

  // The step's panel opening or closing changes how much room the flow has.
  const panelOpen = picked !== null;
  useEffect(() => {
    const timer = fit(60);
    return () => window.clearTimeout(timer);
  }, [panelOpen]);

  // Leaving with changes that aren't saved: the browser asks first.
  useEffect(() => {
    onDirtyChange?.(dirty);
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const onConnect = useCallback(
    (c: Connection) => {
      if (!canEdit || !c.source || !c.target || c.source === c.target) return;
      setEdges((old) => {
        // One line out of each way out: a new one replaces the old.
        const kept = old.filter((e) => !(e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null)));
        return addEdge(edgeOf(c.source, c.target, c.sourceHandle ?? null, Date.now()), kept);
      });
      touch();
    },
    [canEdit, setEdges],
  );

  const addStep = (kind: StepKind) => {
    setAdding(false);
    const id = `s_${Math.random().toString(36).slice(2, 9)}`;
    // After the picked step, or the last one in the flow.
    const out = new Set(edges.map((e) => e.source));
    const anchor = nodes.find((n) => n.id === picked) ?? [...nodes].filter((n) => !out.has(n.id) || isCheck(n.type)).sort((a, b) => b.position.y - a.position.y)[0] ?? nodes[0];
    const made = newStep(kind, id, { x: anchor ? anchor.position.x : 0, y: anchor ? anchor.position.y + 130 : 0 });
    let nextEdges = edges;
    if (anchor) {
      if (isCheck(anchor.type)) {
        const used = new Set(edges.filter((e) => e.source === anchor.id).map((e) => e.sourceHandle));
        const way = !used.has("true") ? "true" : !used.has("false") ? "false" : null;
        if (way) nextEdges = [...edges, edgeOf(anchor.id, id, way)];
      } else {
        // In between: what came after the anchor now comes after the new step.
        const after = edges.filter((e) => e.source === anchor.id);
        nextEdges = [...edges.filter((e) => e.source !== anchor.id), edgeOf(anchor.id, id, null), ...(isCheck(kind) ? after.map((e) => edgeOf(id, e.target, "true")) : after.map((e) => edgeOf(id, e.target, null)))];
      }
    }
    const nextNodes = tidy([...nodes.map((n) => ({ ...n, selected: false })), { id, type: made.type, position: made.position, data: made.data, selected: true }], nextEdges);
    setNodes(nextNodes);
    setEdges(nextEdges);
    setPicked(id);
    touch();
    fit();
  };

  const removeStep = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (!node || (node.type ?? "").startsWith("trigger.")) return;
    const into = edges.filter((e) => e.target === id);
    const outOf = edges.filter((e) => e.source === id);
    let next = edges.filter((e) => e.source !== id && e.target !== id);
    // Close the gap when it sat in a simple line.
    if (into.length === 1 && outOf.length === 1) next = [...next, edgeOf(into[0].source, outOf[0].target, into[0].sourceHandle ?? null, Date.now())];
    setEdges(next);
    setNodes(tidy(nodes.filter((n) => n.id !== id), next));
    setPicked(null);
    touch();
    fit();
  };

  const changeStep = (id: string, patch: { type?: string; data: Record<string, unknown> }) => {
    setNodes((old) => old.map((n) => (n.id === id ? { ...n, type: patch.type ?? n.type, data: patch.data } : n)));
    touch();
  };

  /** Kept for the list and for coming back; what's being edited stays as it is. */
  const known = (now: HomeAutomation) => {
    qc.setQueryData(key, now);
    void qc.invalidateQueries({ queryKey: AUTOMATIONS_KEY(home.id) });
  };
  const saved = (now: HomeAutomation) => {
    setDirty(false);
    setProblem(null);
    setEnabled(now.enabled);
    setPhrases(now.phrases);
    known(now);
    toast.success("Saved");
  };
  const put = (pin?: string) => homeAutomationsApi.save(home.id, automation.id, { name: name.trim() || automation.name, phrases, graph: fromCanvas(nodes, edges), enabled: automation.steps > 0 ? enabled : undefined, pin });
  const save = useMutation({
    mutationFn: () => put(),
    onSuccess: saved,
    onError: (e) => {
      // It unlocks or opens something: that is allowed with the home's PIN, here and now.
      if ((e as { response?: { status?: number } }).response?.status === 428) {
        careful({ title: `Allow ${name.trim() || automation.name}`, say: "It unlocks or opens something by itself. Once it's allowed, anyone in this home can run it from its button.", verb: "Allow and save", hold: "", sure: true, run: async (pin) => saved(await put(pin)) });
      } else setProblem(apiErrorMessage(e, "Couldn't save it. Try again."));
    },
  });
  // Changed since it was saved: it's saved first, so what runs is what you see.
  const run = async (el: Element) => {
    if (dirty) {
      const ok = await save.mutateAsync().catch(() => null);
      if (!ok) return;
      autos.run(ok, el);
    } else autos.run({ ...automation, steps: Math.max(1, automation.steps) }, el);
  };
  const running = autos.busy === automation.id;
  // Its last runs, again once this one is over.
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current && !running) void runs.refetch();
    ran.current = running;
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  const remove = useMutation({
    mutationFn: () => homeAutomationsApi.remove(home.id, automation.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: AUTOMATIONS_KEY(home.id) });
      onDirtyChange?.(false);
      navigate("/home?open=automations");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't delete it.")),
  });

  const pickedNode = nodes.find((n) => n.id === picked) ?? null;
  const pickedModel: FlowNode | null = pickedNode ? { id: pickedNode.id, type: pickedNode.type ?? "", position: pickedNode.position, data: pickedNode.data as Record<string, unknown> } : null;
  const opens = automation.opens || nodes.some((n) => n.type === "home.device" && opensSomething(home.entities.find((e) => e.id === n.data.entity && e.box_id === n.data.box), n.data.action));
  const hasSteps = nodes.some((n) => (n.type ?? "").startsWith("home."));

  return (
    <HomeContext.Provider value={home}>
      <div className="hm flex min-h-0 flex-1 flex-col max-md:overflow-y-auto md:flex-row">
        {/* What to say, its name, its runs */}
        <aside aria-label="About this automation" className="hm-stack w-full shrink-0 overflow-y-auto border-b border-[var(--border)] p-5 !pt-5 md:w-80 md:border-b-0 md:border-r">
          <div><h3>Say this to run it</h3><Phrases value={phrases} canEdit={canEdit} silent={opens && !automation.voice} onChange={(p) => { setPhrases(p); touch(); }} /></div>
          {canEdit && <ByVoice home={home} a={automation} unsaved={dirty} onSaved={known} />}
          <div>
            <h3><label htmlFor="auto-name">Name</label></h3>
            <input id="auto-name" className="hm-field" value={name} maxLength={80} disabled={!canEdit} onChange={(e) => { setName(e.target.value); touch(); }} />
          </div>
          {canEdit && automation.steps > 0 && (
            <div className="hm-list">
              <div className="hm-li">
                <div className="hm-grow"><span className="nm">Switched on</span><span className="st">Off: its phrase, time or device won't start it</span></div>
                <Toggle on={enabled} label="Switched on" onFlip={() => { setEnabled(!enabled); touch(); }} />
              </div>
            </div>
          )}
          <div>
            <h3>Last runs</h3>
            {(runs.data ?? []).length === 0 ? (
              <p className="hm-muted">It hasn't run yet.</p>
            ) : (
              <ul className="hm-list">
                {(runs.data ?? []).slice(0, 5).map((r) => {
                  const w = runWords(r);
                  return (
                    <li key={r.id} className="px-4 py-2.5">
                      <p className={cn("font-medium", w.tone === "bad" ? "text-[var(--danger)]" : w.tone === "warn" && "text-[var(--warning-text)]")}>{w.words}</p>
                      {(r.steps ?? []).map((s, i) => <p key={i} className={cn("text-[13px]", s.status === "error" ? "text-[var(--danger)]" : "hm-muted")}>{s.status === "error" ? "Didn't work: " : ""}{s.text}</p>)}
                      {(r.steps ?? []).length === 0 && r.error && <p className="text-[13px] text-[var(--danger)]">{r.error}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {canEdit && (
            <button
              type="button"
              className="hm-link !ml-0 mt-auto self-start !px-0 !text-[var(--danger)]"
              onClick={async () => {
                if (await confirm({ title: `Delete “${automation.name}”?`, message: "Its steps, phrases and run history go with it. This can't be undone.", confirmLabel: "Delete", danger: true })) remove.mutate();
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden />Delete this automation
            </button>
          )}
        </aside>

        {/* The flow */}
        <div className="relative min-h-[420px] min-w-0 flex-1">
          <div ref={buttons} className="absolute left-3 right-3 top-3 z-10 flex flex-wrap items-start gap-2">
            {canEdit && (
              <div className="relative">
                <button type="button" className="hm-btn hm-float" aria-haspopup="menu" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
                  <Plus className="h-[18px] w-[18px]" aria-hidden />Add a step
                </button>
                {adding && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setAdding(false)} aria-hidden />
                    <ul role="menu" aria-label="Kinds of step" className="ui-pop ui-menu motion-pop-in absolute left-0 top-12 z-20 w-80">
                      {STEP_KINDS.map((k) => {
                        const Icon = ICONS[k.kind];
                        return (
                          <li key={k.kind} role="none">
                            <button type="button" role="menuitem" onClick={() => addStep(k.kind)} className="hm-li">
                              <span className="hm-ic"><Icon width={18} height={18} aria-hidden /></span>
                              <span className="hm-grow"><span className="nm">{k.name}</span><span className="st">{k.about}</span></span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            )}
            {canEdit && (
              <button type="button" className="hm-btn hm-float" onClick={() => { setNodes((old) => tidy(old, edges)); touch(); fit(); }}>
                Tidy up
              </button>
            )}
            <span className="flex-1" />
            <button type="button" className="hm-btn hm-float" disabled={!hasSteps || running || save.isPending} onClick={(e) => void run(e.currentTarget)} title={dirty ? "Saves it first, then runs it" : "Run it now"}>
              {running ? <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden /> : <Play className="h-[18px] w-[18px]" aria-hidden />}{running ? "Running" : "Run it now"}
            </button>
            {canEdit && <button type="button" className={cn("hm-btn hm-float", dirty && "go")} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : dirty ? "Save" : "Saved"}</button>}
          </div>
          {problem && (
            <p role="alert" className="absolute left-3 right-3 top-16 z-10 rounded-2xl border border-[color-mix(in_srgb,var(--danger)_50%,transparent)] bg-[var(--surface)] px-4 py-3 text-[var(--danger)] shadow-md">
              {problem}
            </p>
          )}
          {!hasSteps && canEdit && (
            <p className="hm-muted pointer-events-none absolute inset-x-0 bottom-6 z-10 mx-auto max-w-sm px-4 text-center">
              Tap “Add a step” to say what happens. Tap the “When” box to change how it starts.
            </p>
          )}
          <ReactFlow
            colorMode={colorMode}
            style={{ "--xy-background-color": "transparent" } as CSSProperties}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onInit={(inst) => {
              flow.current = inst;
              fit();
            }}
            onNodesChange={(changes) => {
              const real = changes.filter((c) => c.type !== "remove" || !(nodes.find((n) => n.id === c.id)?.type ?? "").startsWith("trigger."));
              if (real.some((c) => c.type === "remove" || (c.type === "position" && c.dragging === false))) touch();
              onNodesChange(canEdit ? real : real.filter((c) => c.type === "select" || c.type === "dimensions"));
            }}
            onEdgesChange={(changes) => {
              if (!canEdit) return onEdgesChange(changes.filter((c) => c.type === "select"));
              if (changes.some((c) => c.type === "remove")) touch();
              onEdgesChange(changes);
            }}
            onConnect={onConnect}
            onSelectionChange={({ nodes: sel }) => setPicked(sel.length === 1 ? sel[0].id : null)}
            nodesDraggable={canEdit}
            nodesConnectable={canEdit}
            deleteKeyCode={canEdit ? ["Backspace", "Delete"] : null}
            fitView
            fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        {/* The picked step */}
        {pickedModel && (
          <aside aria-label="This step" className="w-full shrink-0 overflow-y-auto border-t border-[var(--border)] p-5 md:w-80 md:border-l md:border-t-0">
            <StepForm
              key={pickedModel.id}
              home={home}
              node={pickedModel}
              canEdit={canEdit}
              onChange={(patch) => changeStep(pickedModel.id, patch)}
              onRemove={() => removeStep(pickedModel.id)}
            />
          </aside>
        )}
      </div>
    </HomeContext.Provider>
  );
}
