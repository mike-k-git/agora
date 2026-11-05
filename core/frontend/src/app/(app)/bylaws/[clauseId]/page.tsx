"use client";

import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FilePen, GitCommitHorizontal, Trash2 } from "lucide-react";

import { ClauseStatusBadge } from "@/components/badges";
import { PendingAmendmentNotice } from "@/components/bylaws/pending-amendment-notice";
import { PageContainer, Section } from "@/components/page-header";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { ClauseVersion } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

/**
 * One node of the amendment chain. Oldest first, so the last entry is the
 * version currently in force.
 */
function VersionEntry({
  version,
  index,
  isCurrent,
}: {
  version: ClauseVersion;
  index: number;
  isCurrent: boolean;
}) {
  const t = useT();
  const label = isCurrent
    ? t.bylaws.detail.current
    : index === 0
      ? t.bylaws.detail.original
      : fill(t.bylaws.detail.version, { n: index + 1 });

  return (
    <li className="relative pl-8">
      <span
        aria-hidden
        className={cn(
          "absolute top-1 left-0 grid size-6 place-items-center rounded-full border",
          isCurrent
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-card text-muted-foreground",
        )}
      >
        <GitCommitHorizontal className="size-3.5" />
      </span>

      <div
        className={cn(
          "rounded-xl border p-4",
          isCurrent ? "border-primary/40 bg-accent/40" : "border-border bg-card",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium tracking-wide uppercase">{label}</span>
          <ClauseStatusBadge status={version.status} />
          {version.sealedAt ? (
            <span className="ml-auto text-xs text-muted-foreground">
              {fill(t.bylaws.detail.sealedOn, { date: formatDate(version.sealedAt, t) })}
            </span>
          ) : null}
        </div>

        <p className="mt-2.5 font-doc text-sm leading-relaxed text-pretty">
          {version.text}
        </p>

        {version.sourceMotion ? (
          <p className="mt-3 text-xs">
            <span className="text-muted-foreground">
              {t.bylaws.detail.producedBy}{" "}
            </span>
            <Link
              href={routes.motion(version.sourceMotion.id)}
              className="text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {version.sourceMotion.title}
            </Link>
          </p>
        ) : null}
      </div>
    </li>
  );
}

export default function ClauseDetailPage({
  params,
}: {
  params: Promise<{ clauseId: string }>;
}) {
  const t = useT();
  const { clauseId } = use(params);
  const canPropose = useCan("bylaw:propose");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.clause(clauseId),
    queryFn: () => api.getClause(clauseId),
  });

  return (
    <PageContainer>
      <Button variant="ghost" size="sm" render={<Link href={routes.bylaws} />}>
        <ArrowLeft aria-hidden />
        {t.bylaws.title}
      </Button>

      {isPending ? <LoadingState className="mt-4" rows={2} /> : null}
      {isError ? (
        <ErrorState className="mt-4" error={error} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <article className="mt-4 flex flex-col gap-8">
          <header>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-base font-semibold text-primary">
                {data.clauseNumber}
              </span>
              <ClauseStatusBadge status={data.status} />
            </div>
            <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
              {data.title}
            </h1>
            <p className="mt-4 font-doc text-base leading-relaxed text-pretty">
              {data.text}
            </p>
            {data.status === "repealed" && data.sourceMotion ? (
              <p className="mt-4 text-sm">
                <span className="text-muted-foreground">
                  {t.bylaws.detail.repealedBy}{" "}
                </span>
                <Link
                  href={routes.motion(data.sourceMotion.id)}
                  className="text-primary underline-offset-4 hover:underline"
                >
                  {data.sourceMotion.title}
                </Link>
              </p>
            ) : null}
          </header>

          {data.pendingAmendment ? (
            <PendingAmendmentNotice
              amendment={data.pendingAmendment}
              currentText={data.text}
              showDiff
            />
          ) : null}

          {/* Administration can only ever ask. Both buttons lead to the motion
              form — there is no path from here that edits the rulebook. */}
          {canPropose && data.status === "active" && !data.pendingAmendment ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                render={
                  <Link
                    href={`${routes.motionsNew}?amendment=amend&clauseId=${data.id}`}
                  />
                }
              >
                <FilePen aria-hidden />
                {t.bylaws.proposeAmendment}
              </Button>
              <Button
                variant="outline"
                render={
                  <Link
                    href={`${routes.motionsNew}?amendment=repeal&clauseId=${data.id}`}
                  />
                }
              >
                <Trash2 aria-hidden />
                {t.bylaws.proposeRepeal}
              </Button>
            </div>
          ) : null}

          <Section title={t.bylaws.detail.history}>
            {data.history.length <= 1 ? (
              <Card render={<p />} className="text-sm text-muted-foreground">
                {t.bylaws.detail.noHistory}
              </Card>
            ) : (
              <ol className="flex flex-col gap-3">
                {data.history.map((version, index) => (
                  <VersionEntry
                    key={version.id}
                    version={version}
                    index={index}
                    isCurrent={index === data.history.length - 1}
                  />
                ))}
              </ol>
            )}
          </Section>
        </article>
      ) : null}
    </PageContainer>
  );
}
