import { cn } from "@/lib/utils";

/**
 * Word-level difference between two versions of a clause.
 *
 * Written by hand rather than pulled from a package: the whole algorithm is
 * thirty lines, clause texts are a few hundred words, and a dependency here
 * would be a permanent cost for a one-screen feature.
 *
 * Splitting keeps the whitespace as its own token, so joining the result back
 * together reproduces the original text exactly — no guessing about spacing
 * when a change lands mid-sentence.
 */
function tokenize(text: string): string[] {
  return text.split(/(\s+)/).filter((part) => part.length > 0);
}

type Op = { kind: "same" | "added" | "removed"; text: string };

/**
 * Classic longest-common-subsequence diff. The table holds the length of the
 * common subsequence for every pair of suffixes; walking it forward from the
 * top-left turns those lengths back into a sequence of operations.
 */
function diffWords(before: string, after: string): Op[] {
  const a = tokenize(before);
  const b = tokenize(after);

  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );

  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ kind: "removed", text: a[i] });
      i++;
    } else {
      ops.push({ kind: "added", text: b[j] });
      j++;
    }
  }
  while (i < a.length) ops.push({ kind: "removed", text: a[i++] });
  while (j < b.length) ops.push({ kind: "added", text: b[j++] });

  return ops;
}

/**
 * Renders one side of the comparison with the changes marked in place.
 *
 * Each column shows its own text in full and highlights only what is specific
 * to it, so the two read as ordinary paragraphs — which matters, because these
 * are the words people are being asked to vote on.
 *
 * `<del>` and `<ins>` rather than styled spans: assistive technology announces
 * them as removals and insertions, so the marks are not colour alone.
 */
export function InlineDiff({
  before,
  after,
  side,
  className,
}: {
  before: string;
  after: string;
  side: "before" | "after";
  className?: string;
}) {
  const ops = diffWords(before, after);
  const dropped = side === "before" ? "added" : "removed";

  return (
    <p className={cn("font-doc text-sm leading-relaxed text-pretty", className)}>
      {ops.map((op, index) => {
        if (op.kind === dropped) return null;
        if (op.kind === "same") return <span key={index}>{op.text}</span>;

        return op.kind === "removed" ? (
          <del
            key={index}
            className="bg-destructive/10 text-destructive decoration-destructive/60"
          >
            {op.text}
          </del>
        ) : (
          <ins key={index} className="bg-primary/10 text-primary no-underline">
            {op.text}
          </ins>
        );
      })}
    </p>
  );
}
