import { mainThreadId, projectStanding, type Standing } from "@/features/sidebar/model";
import type { Project, Thread } from "@/protocol";
import type { Organising } from "@/stores/organising";

/** A chat on the start page, and where it is. */
export interface Item {
  thread: Thread;
  project: Project;
  /** It is its project's Main chat, and goes by the project's name. */
  main: boolean;
  /** The other computer it is on; null for this one. */
  there: string | null;
}

export interface Place {
  project: Project;
  standing: Standing;
  there: string | null;
}

export interface Start {
  /** What waits for the person, latest first. */
  needs: Item[];
  /** What is being worked on now. */
  running: Item[];
  /** Answers not read yet, and what went wrong. */
  news: Item[];
  /** The conversations to go on with: not those above. */
  goOn: Item[];
  /** Every project that is not archived: the pinned ones, then the ones used last. */
  places: Place[];
}

/** One computer's part. */
export interface Source {
  there: string | null;
  projects: readonly Project[];
  threads: readonly Thread[];
  organising: Organising;
}

const GO_ON = 5;

/** What the start page shows, from every computer that is on. */
export function startPage(sources: readonly Source[]): Start {
  const out: Start = { needs: [], running: [], news: [], goOn: [], places: [] };
  for (const { there, projects, threads, organising } of sources) {
    const own = new Map<string, Thread[]>();
    for (const t of threads) {
      const list = own.get(t.project_id);
      if (list) list.push(t);
      else own.set(t.project_id, [t]);
    }
    const mine: Place[] = [];
    for (const project of projects) {
      const its = own.get(project.id) ?? [];
      const main = mainThreadId(project);
      const standing = projectStanding(its, main);
      const archived = project.id in organising.archived;
      const item = (thread: Thread): Item => ({ thread, project, main: thread.id === main, there });
      // What runs or waits is never hidden, archived or not.
      out.needs.push(...standing.waiting.map(item));
      const live = its.filter((t) => !t.archived);
      // A chat whose helpers work is one thing that is going on, not three.
      const busy = live.filter((t) => t.status === "running");
      const ids = new Set(busy.map((t) => t.id));
      out.running.push(...busy.filter((t) => !t.helper || !ids.has(t.helper.of)).map(item));
      if (archived) continue;
      const news = [...(standing.failed ? [standing.failed] : []), ...standing.unread];
      out.news.push(...news.map(item));
      const told = new Set(news.map((t) => t.id));
      out.goOn.push(...live.filter((t) => t.status === "idle" && !t.helper && !told.has(t.id)).map(item));
      mine.push({ project, standing, there });
    }
    const { pinned } = organising;
    const pin = (p: Place) => pinned[p.project.id] ?? Infinity;
    mine.sort((a, b) => (pin(a) === pin(b) ? b.project.last_opened_at - a.project.last_opened_at : pin(a) - pin(b)));
    out.places.push(...mine);
  }
  const latest = (a: Item, b: Item) => b.thread.updated_at - a.thread.updated_at;
  for (const list of [out.needs, out.running, out.news, out.goOn]) list.sort(latest);
  out.goOn = out.goOn.slice(0, GO_ON);
  return out;
}

export const greeting = (hour: number): string => (hour >= 5 && hour < 12 ? "Good morning" : hour >= 12 && hour < 18 ? "Good afternoon" : "Good evening");

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
export const inWords = (n: number): string => NUMBERS[n] ?? String(n);

/** A sentence of the brief: words, some of which lead to a chat. */
export type Sentence = { text: string; item?: Item }[];

/** How things stand, in a sentence or two. */
export function brief({ needs, running, news }: Start, name: (i: Item) => string): Sentence[] {
  const out: Sentence[] = [];
  const [first, second] = needs;
  if (first && !second) out.push([{ text: name(first), item: first }, { text: " is waiting for you." }]);
  else if (first && second && needs.length === 2) out.push([{ text: name(first), item: first }, { text: " and " }, { text: name(second), item: second }, { text: " are waiting for you." }]);
  else if (first) out.push([{ text: `${inWords(needs.length)} chats`, item: first }, { text: " are waiting for you." }]);
  const run = running[0];
  if (run && running.length === 1) out.push([{ text: name(run), item: run }, { text: " is being worked on." }]);
  else if (run) out.push([{ text: `${inWords(running.length)} chats are being worked on.` }]);
  const read = news[0];
  if (read && out.length < 2) out.push([{ text: news.length === 1 ? "There is an answer to read in " : `There are ${inWords(news.length).toLowerCase()} answers to read, first in ` }, { text: name(read), item: read }, { text: "." }]);
  if (out.length === 0) out.push([{ text: "Nothing is waiting for you." }]);
  return out;
}
