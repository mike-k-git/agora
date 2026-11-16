"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { OrganizationStatusCard } from "@/components/auth/organization-status-card";
import { BuildingSelect, useTargetOrg } from "@/components/building-select";
import { OrganizationDangerZone } from "@/components/organization/organization-danger-zone";
import { OrganizationDetailsForm } from "@/components/organization/organization-details-form";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { ErrorState, LoadingState } from "@/components/states";
import { WrongPanel } from "@/components/wrong-panel";
import { Card } from "@/components/ui/card";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import {
  toDeletionStatusView,
  toOrganizationSettingsView,
} from "@/lib/schemas/organization-settings";
import { useT } from "@/lib/i18n/provider";

/**
 * The settings of one building, the one the switcher points at.
 *
 * Settings belong to a single building, so the aggregate "all buildings" scope
 * has no answer of its own and this page asks which one is meant.
 */
export default function OrganizationSettingsPage() {
  const t = useT();
  const canEdit = useCan("building:edit");
  const { defaultOrgId, mustChoose } = useTargetOrg();
  const [chosenOrgId, setChosenOrgId] = useState("");
  const orgId = mustChoose ? chosenOrgId : defaultOrgId;

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.estate,
    queryFn: api.getEstate,
    enabled: canEdit,
  });

  if (!canEdit) {
    return (
      <PageContainer className="max-w-3xl">
        <div className="mt-4">
          <WrongPanel />
        </div>
      </PageContainer>
    );
  }

  const summary = data?.find((building) => building.org.id === orgId);
  const organization = summary ? toOrganizationSettingsView(summary) : null;
  const deletion = organization ? toDeletionStatusView(organization) : null;

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader
        title={t.organizationSettings.title}
        description={t.organizationSettings.subtitle}
      />

      {mustChoose ? (
        <Card className="mt-6 flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {t.organizationSettings.chooseBuilding}
          </p>
          <BuildingSelect
            aria-label={t.organizationSettings.chooseBuilding}
            value={chosenOrgId}
            onChange={(event) => setChosenOrgId(event.target.value)}
          />
        </Card>
      ) : null}

      {isPending ? <LoadingState className="mt-6" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-6" error={error} onRetry={() => refetch()} />
      ) : null}

      {data && orgId !== "" && !organization ? (
        <Card render={<p />} className="mt-6 text-sm text-muted-foreground">
          {t.organizationSettings.notFound}
        </Card>
      ) : null}

      {deletion ? (
        <div className="mt-6">
          <OrganizationStatusCard organization={deletion} />
        </div>
      ) : organization ? (
        <div className="mt-6 flex flex-col gap-8">
          <Section title={t.organizationSettings.detailsTitle}>
            <OrganizationDetailsForm
              key={organization.orgId}
              organization={organization}
            />
          </Section>
          <Section title={t.organizationSettings.dangerTitle}>
            <OrganizationDangerZone
              key={organization.orgId}
              organization={organization}
            />
          </Section>
        </div>
      ) : null}
    </PageContainer>
  );
}
