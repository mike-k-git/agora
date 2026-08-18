"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Info, ShieldCheck, Trash2 } from "lucide-react";

import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormInput } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import { updateProfileSchema, type UpdateProfileValues } from "@/lib/schemas/settings";
import { t } from "@/lib/i18n";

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
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.settings, updated);
      queryClient.invalidateQueries({ queryKey: queryKeys.session });
    },
  });

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader title={t.settings.title} description={t.settings.subtitle} />

      {isPending ? <LoadingState className="mt-6" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-6" message={error.message} onRetry={() => refetch()} />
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
              <FormInput
                label={t.settings.displayName}
                error={errors.name?.message}
                {...register("name")}
              />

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

              <div className="flex items-center gap-3">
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

          <Section title={t.settings.security}>
            <Card padding="lg" className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
                  <span className="text-sm font-medium">{t.settings.twoFactor}</span>
                  <Badge variant={data.twoFactorEnabled ? "secondary" : "outline"}>
                    {data.twoFactorEnabled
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
                <Button variant="destructive" size="sm" disabled>
                  <Trash2 aria-hidden />
                  {t.settings.deleteConfirm}
                </Button>
              </div>

              <BackendPendingNote />
            </Card>
          </Section>
        </div>
      ) : null}
    </PageContainer>
  );
}
