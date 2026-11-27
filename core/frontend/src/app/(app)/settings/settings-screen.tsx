"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { DoorOpen, Info, ShieldCheck } from "lucide-react";

import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { OrganizationRequests } from "@/components/auth/organization-requests";
import type { OrganizationRequestsView } from "@/lib/schemas/organization-request";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { DeleteAccountDialog } from "@/components/settings/delete-account-dialog";
import { ExportDataButton } from "@/components/settings/export-data-button";
import { ProfileForm } from "@/components/settings/profile-form";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { buildingLabel } from "@/lib/format";
import { routes } from "@/lib/routes";
import { fill } from "@/lib/i18n";
import { useSavedLocale, useT } from "@/lib/i18n/provider";

/**
 * Two-factor sign-in and a password change are not built in Core before the evaluation,
 * so the security section is hidden. Its code and words stay for when they come.
 */
const SHOW_SECURITY = false;

function BackendPendingNote() {
  const t = useT();
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      {t.settings.backendPending}
    </p>
  );
}

export function SettingsScreen({
  requests = null,
}: {
  /** The building requests as the server read them, or null to load them here. */
  requests?: OrganizationRequestsView | null;
}) {
  const t = useT();
  const { demoData } = useAuth();
  const saved = useSavedLocale();
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.settings,
    queryFn: api.getSettings,
  });

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader title={t.settings.title} description={t.settings.subtitle} />

      {isPending ? <LoadingState className="mt-6" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-6" error={error} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <div className="mt-6 flex flex-col gap-8">
          <Section title={t.settings.profile}>
            <ProfileForm settings={data} />
          </Section>

          {/* The question the page is really asked in a multi-building app:
              not "who am I" but "what am I allowed to do, and where". Every
              fact here came from `GET /auth/me` and is already in the session,
              which is why it renders whether or not anything else loads. */}
          <Section title={t.settings.accessTitle}>
            <Card padding="lg" className="flex flex-col gap-4">
              {data.access.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t.settings.accessEmpty}</p>
              ) : (
                data.access.map((membership) => (
                  <div key={membership.orgId} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">
                        {buildingLabel(membership, t)}
                      </span>
                      {membership.isAdmin ? (
                        <Badge variant="secondary">
                          <ShieldCheck className="size-3" aria-hidden />
                          {t.settings.accessAdmin}
                        </Badge>
                      ) : null}
                    </div>
                    {membership.orgAddress ? (
                      <span className="text-xs text-muted-foreground">
                        {membership.orgAddress}
                      </span>
                    ) : null}
                    <span className="text-xs text-muted-foreground">
                      {membership.units.length === 0
                        ? t.settings.accessNoUnit
                        : membership.units
                            .map((held) =>
                              fill(t.organization.unitLine, {
                                unit: held.unit ?? t.common.notAvailable,
                                role:
                                  held.unitRole === "OWNER"
                                    ? t.units.ownerInline
                                    : t.units.tenantInline,
                              }),
                            )
                            .join(" · ")}
                    </span>
                  </div>
                ))
              )}
            </Card>
          </Section>

          {/* An invitation can arrive as a bare code, by mail or by message, and the
              welcome page that takes one is shown only to an account with no building
              yet. `/join` takes it from anyone signed in. */}
          <Section title={t.nav.joinBuilding}>
            <Card padding="lg" className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground text-pretty">{t.settings.joinHint}</p>
              <Button variant="outline" size="sm" render={<Link href={routes.join} />}>
                <DoorOpen aria-hidden />
                {t.settings.joinAction}
              </Button>
            </Card>
          </Section>

          {/* Belonging to one building does not stop anyone asking for another, and
              `/welcome` is closed to an account that already has a building. */}
          <Section title={t.settings.requestBuildingTitle}>
            <OrganizationRequests initialView={requests} />
          </Section>

          <Section title={t.language.label}>
            <Card padding="lg" className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {saved === null ? t.language.automaticHint : t.language.settingsHint}
              </p>
              <LanguageSwitcher bordered />
            </Card>
          </Section>

          {/* Two-factor sign-in (#199) and a password change wait for Core; until
              then nothing here can be used, so the section is not shown. */}
          {SHOW_SECURITY ? (
            <Section title={t.settings.security}>
              <Card padding="lg" className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
                    <span className="text-sm font-medium">{t.settings.twoFactor}</span>
                    <Badge variant={data.twoFactorEnabled ? "secondary" : "outline"}>
                      {data.twoFactorEnabled === null
                        ? t.settings.notReported
                        : data.twoFactorEnabled
                          ? t.settings.twoFactorOn
                          : t.settings.twoFactorOff}
                    </Badge>
                  </div>
                  <Button variant="outline" size="sm" disabled>
                    {data.twoFactorEnabled
                      ? t.settings.twoFactorDisable
                      : t.settings.twoFactorEnable}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-medium">{t.settings.changePassword}</span>
                  <Button variant="outline" size="sm" disabled>
                    {t.settings.changePassword}
                  </Button>
                </div>

                <BackendPendingNote />
              </Card>
            </Section>
          ) : null}

          <Section title={t.settings.dataTitle}>
            <Card padding="lg" className="flex flex-col gap-3">
              <h3 className="font-heading text-sm font-semibold">{t.settings.exportTitle}</h3>
              <p className="text-sm text-muted-foreground text-pretty">
                {t.settings.exportDescription}
              </p>
              <ExportDataButton mentionsEmail={!demoData} />
            </Card>

            <Card variant="destructive" padding="lg" className="mt-4 flex flex-col gap-4">
              <p className="text-sm text-pretty">{t.settings.deleteDescription}</p>

              <dl className="grid gap-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium tracking-wide uppercase">
                    {t.settings.deleteErasedTitle}
                  </dt>
                  <dd className="mt-1 text-sm text-muted-foreground text-pretty">
                    {t.settings.deleteErased}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium tracking-wide uppercase">
                    {t.settings.deleteRetainedTitle}
                  </dt>
                  <dd className="mt-1 text-sm text-muted-foreground text-pretty">
                    {t.settings.deleteRetained}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-center gap-3">
                <DeleteAccountDialog />
              </div>
            </Card>
          </Section>
        </div>
      ) : null}
    </PageContainer>
  );
}
