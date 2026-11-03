"use client";

import { useState } from "react";
import Link from "next/link";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { BuildingSelect, useTargetOrg } from "@/components/building-select";
import { MotionRow } from "@/components/motions/motion-row";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { t } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import type { MotionScope } from "@/lib/schemas/motion-draft";

const EMPTY: Record<MotionScope, string> = {
  drafts: t.motions.emptyDrafts,
  active: t.motions.emptyActive,
  past: t.motions.emptyPast,
};

/**
 * One building's motions in one scope, a page at a time. The building and scope
 * are in the query key, so changing either starts again from the first page:
 * Core's cursor means nothing outside the list it came from.
 */
function MotionList({ orgId, scope }: { orgId: string; scope: MotionScope }) {
  const motions = useInfiniteQuery({
    queryKey: queryKeys.motions(orgId, scope),
    queryFn: ({ pageParam }) =>
      api.getMotionPage({ organizationId: orgId, scope, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  if (motions.isPending) return <LoadingState rows={3} />;
  if (motions.isError) {
    return <ErrorState error={motions.error} onRetry={() => motions.refetch()} />;
  }

  const items = motions.data.pages.flatMap((page) => page.items);
  if (items.length === 0) return <EmptyState title={EMPTY[scope]} />;

  return (
    <div className="flex flex-col items-start gap-3">
      <Card padding="none" className="w-full">
        {items.map((motion) => (
          <MotionRow key={motion.id} motion={motion} />
        ))}
      </Card>
      {motions.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          loading={motions.isFetchingNextPage}
          onClick={() => motions.fetchNextPage()}
        >
          {t.motions.loadMore}
        </Button>
      ) : null}
    </div>
  );
}

export default function MotionsPage() {
  const canCreate = useCan("motion:create");
  const { defaultOrgId, mustChoose } = useTargetOrg();
  const [chosenOrgId, setChosenOrgId] = useState("");
  const orgId = mustChoose ? chosenOrgId : defaultOrgId;

  const [selected, setSelected] = useState<MotionScope>("active");
  // Drafts are for administrators, so leaving that panel leaves that tab.
  const scope: MotionScope = selected === "drafts" && !canCreate ? "active" : selected;

  return (
    <PageContainer>
      <PageHeader
        title={t.motions.title}
        description={t.motions.subtitle}
        actions={
          canCreate ? (
            <Button render={<Link href={routes.motionsNew} />}>
              <Plus aria-hidden />
              {t.motions.create}
            </Button>
          ) : null
        }
      />

      {/* Core lists one building at a time, and mixing pages of several would
          lose rows. So "all buildings" has to name the one it means here. */}
      {mustChoose ? (
        <Card className="mt-6 flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">{t.motions.chooseBuilding}</p>
          <BuildingSelect
            aria-label={t.motions.chooseBuilding}
            value={chosenOrgId}
            onChange={(event) => setChosenOrgId(event.target.value)}
          />
        </Card>
      ) : null}

      {orgId !== "" ? (
        <Tabs
          value={scope}
          onValueChange={(value) => setSelected(value as MotionScope)}
          className="mt-6"
        >
          <TabsList>
            {canCreate ? (
              <TabsTrigger value="drafts">{t.motions.tabDrafts}</TabsTrigger>
            ) : null}
            <TabsTrigger value="active">{t.motions.tabActive}</TabsTrigger>
            <TabsTrigger value="past">{t.motions.tabPast}</TabsTrigger>
          </TabsList>

          <TabsContent value={scope} className="mt-4">
            <MotionList key={`${orgId}:${scope}`} orgId={orgId} scope={scope} />
          </TabsContent>
        </Tabs>
      ) : null}
    </PageContainer>
  );
}
