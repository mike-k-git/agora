"use client";

import { Suspense, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Search as SearchIcon } from "lucide-react";

import { SearchTypeBadge } from "@/components/badges";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, queryKeys } from "@/lib/api/client";
import { fill, t } from "@/lib/i18n";
import { routes } from "@/lib/routes";

const MIN_QUERY_LENGTH = 2;

function SearchResults({ query }: { query: string }) {
  const enabled = query.length >= MIN_QUERY_LENGTH;

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.search(query),
    queryFn: () => api.search(query),
    enabled,
  });

  if (!enabled) return <EmptyState message={t.search.prompt} />;
  // `isPending` stays true for a disabled query, so it is only meaningful here.
  if (isPending) return <LoadingState rows={3} />;
  if (isError) return <ErrorState message={error.message} onRetry={() => refetch()} />;
  if (data.length === 0) return <EmptyState message={t.search.empty} />;

  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        {fill(t.search.resultsFor, { query })}
      </p>
      <ul className="flex flex-col gap-3">
        {data.map((result) => (
          <li key={`${result.type}-${result.id}`}>
            <Link
              href={result.href}
              className="group block rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <div className="flex flex-wrap items-center gap-2">
                <SearchTypeBadge type={result.type} />
                <h2 className="font-heading text-base font-semibold group-hover:text-primary">
                  {result.title}
                </h2>
              </div>
              <p className="mt-2 text-sm text-muted-foreground text-pretty">
                {result.excerpt}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function SearchPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const submittedQuery = (searchParams.get("q") ?? "").trim();
  const [draft, setDraft] = useState(submittedQuery);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = draft.trim();
    // The URL is the source of truth so a result page can be shared or bookmarked.
    router.replace(
      trimmed ? `${routes.search}?q=${encodeURIComponent(trimmed)}` : routes.search,
    );
  }

  return (
    <>
      <form onSubmit={onSubmit} role="search" className="mt-6 flex gap-2">
        <Input
          type="search"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t.search.placeholder}
          aria-label={t.search.placeholder}
          className="h-9"
        />
        <Button type="submit" size="lg">
          <SearchIcon aria-hidden />
          {t.common.search}
        </Button>
      </form>

      <div className="mt-6">
        <SearchResults query={submittedQuery} />
      </div>
    </>
  );
}

export default function SearchPage() {
  return (
    <PageContainer className="max-w-3xl">
      <PageHeader title={t.search.title} description={t.search.subtitle} />
      {/* `useSearchParams` needs a Suspense boundary above it. */}
      <Suspense fallback={<Skeleton className="mt-6 h-9 w-full rounded-lg" />}>
        <SearchPageContent />
      </Suspense>
    </PageContainer>
  );
}
