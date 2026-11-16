"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { SearchTypeBadge } from "@/components/badges";
import { RecordCard, RecordBody, RecordMeta } from "@/components/record-card";
import { OrgBadge } from "@/components/org-badge";
import { PageContainer } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { api, queryKeys } from "@/lib/api/client";
import { fill } from "@/lib/i18n";
import { MIN_QUERY_LENGTH } from "@/lib/search";
import { useT } from "@/lib/i18n/provider";

function SearchResults({ query }: { query: string }) {
  const t = useT();
  const enabled = query.length >= MIN_QUERY_LENGTH;

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.search(query),
    queryFn: () => api.search(query),
    enabled,
  });

  if (!enabled) return <EmptyState title={t.search.prompt} />;
  // `isPending` stays true for a disabled query, so it is only meaningful here.
  if (isPending) return <LoadingState rows={3} />;
  if (isError) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (data.length === 0) return <EmptyState title={t.search.empty} />;

  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        {fill(t.search.resultsFor, { query })}
      </p>
      <ul className="flex flex-col gap-3">
        {data.map((result) => (
          <li key={`${result.type}-${result.id}`}>
            <RecordCard href={result.href}>
              <RecordMeta>
                <OrgBadge org={result.org} />
                <SearchTypeBadge type={result.type} />
              </RecordMeta>
              <h2 className="mt-3 font-heading text-base font-semibold group-hover:text-primary">
                {result.title}
              </h2>
              <RecordBody>{result.excerpt}</RecordBody>
            </RecordCard>
          </li>
        ))}
      </ul>
    </>
  );
}

function SubmittedQuery() {
  const searchParams = useSearchParams();
  return <SearchResults query={(searchParams.get("q") ?? "").trim()} />;
}

/**
 * Results only. The field that got the viewer here is in the header, where it
 * is reachable from every screen; drawing a second one below it would ask the
 * same question twice and leave two answers to keep in step.
 */
export default function SearchPage() {
  const t = useT();
  return (
    <PageContainer className="max-w-3xl">
      {/* The visible heading of this page is the query itself, which is not
          always present — so the landmark name is carried here instead. */}
      <h1 className="sr-only">{t.search.title}</h1>
      {/* `useSearchParams` needs a Suspense boundary above it. */}
      <Suspense fallback={<LoadingState rows={3} />}>
        <SubmittedQuery />
      </Suspense>
    </PageContainer>
  );
}
