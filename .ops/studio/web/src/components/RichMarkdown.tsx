import { useMemo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";

interface RichMarkdownProps {
  markdown: string;
  slug?: string;
  className?: string;
  inline?: boolean;
}

function resolveImageSrc(src: string | undefined, slug?: string): string {
  if (!src) return "";
  if (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("data:") ||
    src.startsWith("/")
  ) {
    return src;
  }
  if (!slug) return src;
  const cleaned = src.replace(/^(\.\.\/)+/, "").replace(/^\.\//, "");
  if (cleaned.startsWith("assets/")) {
    const assetRel = cleaned.slice("assets/".length);
    return `/api/roadmaps/${encodeURIComponent(slug)}/assets/${assetRel}`;
  }
  return `/api/roadmaps/${encodeURIComponent(slug)}/assets/${cleaned}`;
}

/**
 * Normalizes LaTeX delimiters (\(...\) -> $...$, \[...\] -> $$...$$) and fixes CommonMark
 * CJK punctuation flanking around **bold** spans strictly outside fenced/inline code blocks.
 */
export function normalizeRichMarkdown(raw: string): string {
  if (!raw) return "";
  const codeSegments = raw.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return codeSegments
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      let out = segment;
      out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) => `\n$$\n${expr.trim()}\n$$\n`);
      out = out.replace(/\\\((.+?)\\\)/g, (_m, expr: string) => `$${expr.trim()}$`);
      // Expand single-line standalone $$...$$ paragraphs onto multiline display blocks for remark-math v6
      out = out.replace(
        /^[ \t]*\$\$([^\n$]+?)\$\$[ \t]*$/gm,
        (_m, expr: string) => `\n$$\n${expr.trim()}\n$$\n`,
      );

      // Mask math blocks with punctuation-bounded placeholders so **bold** wrapping $...$
      // is seen intact and CommonMark flanking spaces are applied whenever $ or CJK punct touches **
      const maskedMath: string[] = [];
      out = out.replace(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g, (match) => {
        const idx = maskedMath.length;
        maskedMath.push(match);
        return `!MATH${idx}!`;
      });

      out = out.replace(
        /\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*/g,
        (full: string, inner: string, offset: number, source: string) => {
          const trimmed = inner.trim();
          if (!trimmed) return full;
          const before = offset > 0 ? source[offset - 1] : "";
          const after = offset + full.length < source.length ? source[offset + full.length] : "";
          const startsPunct = /^[\p{P}\p{S}]/u.test(trimmed);
          const endsPunct = /[\p{P}\p{S}]$/u.test(trimmed);
          const pre = startsPunct && before && !/[\s\p{P}]/u.test(before) ? " " : "";
          const post = endsPunct && after && !/[\s\p{P}]/u.test(after) ? " " : "";
          return `${pre}**${trimmed}**${post}`;
        },
      );

      return out.replace(/!MATH(\d+)!/g, (_m, idxStr: string) => maskedMath[Number(idxStr)] ?? "");
    })
    .join("");
}

export function RichMarkdown({ markdown, slug, className, inline = false }: RichMarkdownProps) {
  const normalized = useMemo(() => normalizeRichMarkdown(markdown), [markdown]);

  if (inline) {
    return (
      <span className={className ? `studio-prose inline ${className}` : "studio-prose inline"}>
        <Markdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          components={{
            p: ({ children }) => <span>{children}</span>,
            a: ({ href, children, ...rest }) => (
              <a
                {...rest}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--accent)] underline underline-offset-4"
              >
                {children}
              </a>
            ),
          }}
        >
          {normalized}
        </Markdown>
      </span>
    );
  }

  return (
    <div className={className ? `studio-prose ${className}` : "studio-prose"}>
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          img: ({ src, alt, ...rest }) => (
            <img
              {...rest}
              src={resolveImageSrc(src, slug)}
              alt={alt ?? "学习草图"}
              loading="lazy"
            />
          ),
          a: ({ href, children, ...rest }) => (
            <a
              {...rest}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent)] underline underline-offset-4"
            >
              {children}
            </a>
          ),
        }}
      >
        {normalized}
      </Markdown>
    </div>
  );
}
