import Link from "next/link";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * There is no typography plugin in this project, so each element the legal
 * texts use is styled here. Anything they do not use renders unstyled, which is
 * the prompt to add it.
 */
const components: Components = {
  h1: ({ children }) => (
    <h1 className="font-heading text-2xl font-semibold tracking-tight">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-8 font-heading text-lg font-semibold">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-6 font-heading text-base font-semibold">{children}</h3>
  ),
  p: ({ children }) => <p className="mt-3 text-pretty">{children}</p>,
  ul: ({ children }) => <ul className="mt-3 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="mt-3 list-decimal space-y-1 pl-5">{children}</ol>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  // The texts link to each other by path; those stay client-side navigations.
  a: ({ href = "", children }) =>
    href.startsWith("/") ? (
      <Link href={href} className="underline underline-offset-2">
        {children}
      </Link>
    ) : (
      <a href={href} className="underline underline-offset-2">
        {children}
      </a>
    ),
  table: ({ children }) => (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-left">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-border px-2 py-1.5 font-semibold">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border px-2 py-1.5 align-top">{children}</td>
  ),
};

export function LegalDocumentView({ source, notice }: { source: string; notice: string }) {
  return (
    <article className="mx-auto w-full max-w-2xl px-4 py-12 text-sm leading-relaxed sm:px-6">
      {notice ? (
        <p className="mb-6 rounded-lg border border-border bg-muted/50 px-3 py-2 text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </Markdown>
    </article>
  );
}
