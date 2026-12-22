import type { HighlighterGeneric, ThemedToken } from "shiki";

/**
 * Syntax highlighting with shiki, loaded on first use: the library, each language and the two
 * themes are separate chunks, fetched from the app's own files (no network beyond that).
 */

type Highlighter = HighlighterGeneric<string, string>;

const LIGHT = "github-light-default";
const DARK = "github-dark-default";
const MAX_CACHE = 200;
const MAX_CHARS = 200_000;

let highlighter: Promise<Highlighter> | null = null;
let langIndex: Promise<{ names: Set<string>; aliases: Record<string, string> }> | null = null;
const loadedLangs = new Set<string>(["text"]);
const loading = new Map<string, Promise<void>>();
const cache = new Map<string, ThemedToken[][]>();

const EXTRA_ALIASES: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  ps1: "powershell",
  ps: "powershell",
  rs: "rust",
  py: "python",
  ts: "typescript",
  js: "javascript",
  yml: "yaml",
  md: "markdown",
  golang: "go",
  "c++": "cpp",
  plaintext: "text",
  txt: "text",
  diff: "diff",
  patch: "diff",
};

function getHighlighter(): Promise<Highlighter> {
  highlighter ??= (async () => {
    const shiki = await import("shiki");
    return (await shiki.createHighlighter({
      themes: [LIGHT, DARK],
      langs: [],
      engine: shiki.createJavaScriptRegexEngine(),
    })) as unknown as Highlighter;
  })();
  return highlighter;
}

function getLangIndex() {
  langIndex ??= import("shiki").then((s) => {
    const aliases: Record<string, string> = {};
    for (const info of s.bundledLanguagesInfo) for (const a of info.aliases ?? []) aliases[a] = info.id;
    return { names: new Set(Object.keys(s.bundledLanguages)), aliases };
  });
  return langIndex;
}

/** The shiki name of a language tag ("tsx", "sh", "rs"), or "text" when unknown. */
export async function resolveLanguage(tag: string | undefined | null): Promise<string> {
  if (!tag) return "text";
  const t = tag.toLowerCase().trim();
  const mapped = EXTRA_ALIASES[t] ?? t;
  if (mapped === "text") return "text";
  const idx = await getLangIndex();
  if (idx.names.has(mapped)) return mapped;
  const alias = idx.aliases[mapped];
  return alias && idx.names.has(alias) ? alias : "text";
}

/** Guess a language from a file name. */
export function languageFromPath(path: string): string {
  const name = path.split("/").pop() ?? path;
  const lower = name.toLowerCase();
  if (lower === "dockerfile") return "docker";
  if (lower === "makefile") return "make";
  const ext = lower.includes(".") ? lower.split(".").pop()! : "";
  return EXTRA_ALIASES[ext] ?? ext ?? "text";
}

async function ensureLanguage(h: Highlighter, lang: string): Promise<void> {
  if (loadedLangs.has(lang)) return;
  let p = loading.get(lang);
  if (!p) {
    p = h
      .loadLanguage(lang as never)
      .then(() => {
        loadedLangs.add(lang);
      })
      .catch(() => {
        loadedLangs.add(lang);
      });
    loading.set(lang, p);
  }
  await p;
}

/**
 * Tokens for `code`, one array per line, each token carrying `--shiki-light` and
 * `--shiki-dark` colours in `htmlStyle`. `null` for plain text or very large input.
 */
export async function tokenize(code: string, languageTag: string | undefined | null): Promise<ThemedToken[][] | null> {
  if (code.length > MAX_CHARS) return null;
  const lang = await resolveLanguage(languageTag);
  if (lang === "text") return null;
  const key = `${lang}\u0000${code}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const h = await getHighlighter();
  await ensureLanguage(h, lang);
  if (!h.getLoadedLanguages().includes(lang)) return null;
  const result = h.codeToTokens(code, {
    lang,
    themes: { light: LIGHT, dark: DARK },
    defaultColor: false,
  });
  cache.set(key, result.tokens);
  if (cache.size > MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  return result.tokens;
}
