"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { MotionCard } from "@/components/motions/motion-card";
import { MotionAdminRow } from "@/components/motions/motion-admin-row";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

type Scope = "active" | "past";

function MotionList({ scope, asAdmin }: { scope: Scope; asAdmin: boolean }) {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.motions(scope),
    queryFn: () => api.getMotions(scope),
  });

  if (isPending) return <LoadingState rows={3} />;
  if (isError) return <ErrorState message={error.message} onRetry={() => refetch()} />;
  if (data.length === 0) {
    return (
      <EmptyState
        title={scope === "active" ? t.motions.emptyActive : t.motions.emptyPast}
      />
    );
  }

  // The administrative list is a register: status and timing, no ballot. The
  // resident list is a ballot paper and says where the viewer's own vote stands.
  if (asAdmin) {
    return (
      <Card padding="none">
        {data.map((motion) => (
          <MotionAdminRow key={motion.id} motion={motion} />
        ))}
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {data.map((motion) => (
        <MotionCard key={motion.id} motion={motion} />
      ))}
    </div>
  );
}

export default function MotionsPage() {
  const canCreate = useCan("motion:create");
  const [scope, setScope] = useState<Scope>("active");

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

      <Tabs
        value={scope}
        onValueChange={(value) => setScope(value as Scope)}
        className="mt-6"
      >
        <TabsList>
          <TabsTrigger value="active">{t.motions.tabActive}</TabsTrigger>
          <TabsTrigger value="past">{t.motions.tabPast}</TabsTrigger>
        </TabsList>

        <TabsContent value="active" className="mt-4">
          <MotionList scope="active" asAdmin={canCreate} />
        </TabsContent>
        <TabsContent value="past" className="mt-4">
          <MotionList scope="past" asAdmin={canCreate} />
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
