"use client";

import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Info, ShieldCheck } from "lucide-react";

import { OrganizationRequests } from "@/components/auth/organization-requests";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { DeleteAccountDialog } from "@/components/settings/delete-account-dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormInput } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import { refreshAccess } from "@/lib/auth/client-actions";
import { buildingLabel } from "@/lib/format";
import { updateProfileSchema, type UpdateProfileValues } from "@/lib/schemas/settings";
import { fill, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

function BackendPendingNote() {
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      {t.settings.backendPending}
    </p>
  );
}

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const router = useRouter();

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.settings,
    queryFn: api.getSettings,
  });

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<UpdateProfileValues>({
    resolver: zodResolver(updateProfileSchema),
    // The form mounts only once `data` exists, so this reads the loaded value.
    values: { name: data?.name ?? "" },
  });

  const updateProfile = useMutation({
    mutationFn: (values: UpdateProfileValues) => api.updateProfile(values.name),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.settings, updated);

      // The header greets the viewer by the name in the session, which is a
      // cookie and not a query — invalidating a key would reach nothing. A new
      // one has to be issued and the server tree re-rendered with it.
      await refreshAccess();
      router.refresh();
    },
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
            <Card
              render={
                <form
                  onSubmit={handleSubmit((values) => updateProfile.mutate(values))}
                  noValidate
                />
              }
              padding="lg"
              className="flex flex-col gap-4"
            >
              {/* Read-only where the source of truth has no write path. A
                  field that accepts typing and discards it is worse than one
                  that says why it cannot. */}
              {data.canEditProfile ? (
                <FormInput
                  label={t.settings.displayName}
                  error={errors.name?.message}
                  {...register("name")}
                />
              ) : (
                <FormInput
                  label={t.settings.displayName}
                  value={data.name ?? t.common.notAvailable}
                  readOnly
                  disabled
                  description={t.settings.profileReadOnly}
                />
              )}

              <FormInput
                label={t.settings.email}
                value={data.email}
                readOnly
                disabled
                description={
                  data.authProvider === "oauth" ? t.settings.emailReadOnly : undefined
                }
              />

              {updateProfile.isError ? (
                <FormError>{updateProfile.error.message}</FormError>
              ) : null}

              <div
                className={cn("flex items-center gap-3", !data.canEditProfile && "hidden")}
              >
                <Button type="submit" disabled={!isDirty} loading={updateProfile.isPending}>
                  {updateProfile.isPending ? t.common.saving : t.common.save}
                </Button>
                {updateProfile.isSuccess ? (
                  <span aria-live="polite" className="text-sm text-primary">
                    {t.settings.saved}
                  </span>
                ) : null}
              </div>
            </Card>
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
                        {buildingLabel(membership)}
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
                                    ? t.units.owner.toLowerCase()
                                    : t.units.tenant.toLowerCase(),
                              }),
                            )
                            .join(" · ")}
                    </span>
                  </div>
                ))
              )}
            </Card>
          </Section>

          {/* Belonging to one building does not stop anyone asking for another, and
              `/welcome` is closed to an account that already has a building. */}
          <Section title={t.settings.requestBuildingTitle}>
            <OrganizationRequests />
          </Section>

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

          <Section title={t.settings.dataTitle}>
            <Card variant="destructive" padding="lg" className="flex flex-col gap-4">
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
