import { ImageIcon } from "lucide-react";
import { memo, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/cn";
import { openExternal } from "@/lib/openExternal";
import { CodeBlock } from "../code/CodeBlock";
import { splitBlocks } from "./splitBlocks";

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

function textOf(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

const components: Components = {
  pre({ node }) {
    const code = (node as HastNode | undefined)?.children?.find((c) => c.tagName === "code");
    const cls = code?.properties?.className;
    const lang = Array.isArray(cls)
      ? (cls.find((c) => typeof c === "string" && c.startsWith("language-")) as string | undefined)?.slice(9)
      : undefined;
    return <CodeBlock code={textOf(code).replace(/\n$/, "")} language={lang ?? null} />;
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        onClick={(e) => {
          if (!href) return;
          e.preventDefault();
          openExternal(href);
        }}
      >
        {children}
      </a>
    );
  },
  // Pictures are not loaded: the app fetches nothing from the network on its own. They show
  // as a link the person can open.
  img({ src, alt }) {
    const url = typeof src === "string" ? src : undefined;
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="inline-flex items-center gap-1"
        onClick={(e) => {
          e.preventDefault();
          if (url) openExternal(url);
        }}
      >
        <ImageIcon className="inline size-3.5" />
        {alt || "image"}
      </a>
    );
  },
  input({ type, checked }) {
    if (type !== "checkbox") return null;
    return <input type="checkbox" checked={!!checked} readOnly disabled className="mr-1.5 align-[-1px] accent-[var(--accent)]" />;
  },
};

const Block = memo(function Block({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {text}
    </ReactMarkdown>
  );
});

export interface MarkdownProps {
  /** Markdown source. Raw HTML in it is shown as text, never run. */
  children: string;
  className?: string;
}

/**
 * Renders the agent's markdown (GitHub flavour: tables, task lists, strikethrough, autolinks).
 * Safe: no raw HTML, `javascript:` links dropped, pictures not fetched. Links open in the
 * system browser. Cheap to re-render while text streams: blocks are memoised, so only the one
 * that changed renders again.
 */
export function Markdown({ children, className }: MarkdownProps) {
  const blocks = useMemo(() => splitBlocks(children), [children]);
  return (
    <div className={cn("pp-prose", className)}>
      {blocks.map((b, i) => (
        <Block key={i} text={b} />
      ))}
    </div>
  );
}
