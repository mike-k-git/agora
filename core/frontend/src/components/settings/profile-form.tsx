"use client";

import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormInput } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import type { AccountSettings } from "@/lib/api/types";
import { refreshAccess } from "@/lib/auth/client-actions";
import {
  profileFormSchema,
  toProfilePatch,
  type ProfileFormValues,
  type ProfilePatch,
} from "@/lib/schemas/settings";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/**
 * The account's name and address. The name is editable when the settings carry the
 * saved parts, and read-only when they could not be read: a field that accepts typing
 * and cannot say what changed is worse than one that says why it is off.
 */
export function ProfileForm({ settings }: { settings: AccountSettings }) {
  const t = useT();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [saved, setSaved] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useLocalizedForm<ProfileFormValues>({
    resolver: zodResolver(profileFormSchema(settings, t)),
    values: { firstName: settings.firstName ?? "", lastName: settings.lastName ?? "" },
  });

  const save = useMutation({
    mutationFn: (patch: ProfilePatch) => api.updateProfile(patch),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.settings, updated);

      // The header shows the name in the session, which is a cookie and not a query, so
      // a new one has to be issued and the server tree re-rendered with it.
      const refreshed = await refreshAccess();
      router.refresh();
      setSaved(refreshed.ok ? t.settings.saved : t.settings.savedNotShown);
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });

  function submit(values: ProfileFormValues) {
    setSaved(null);
    const patch = toProfilePatch(values, settings);
    if (patch) save.mutate(patch);
  }

  return (
    <Card
      render={<form onSubmit={handleSubmit(submit)} noValidate />}
      padding="lg"
      className="flex flex-col gap-4"
    >
      {settings.canEditProfile ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <FormInput
            label={t.settings.firstName}
            autoComplete="given-name"
            error={errors.firstName?.message}
            {...register("firstName")}
          />
          <FormInput
            label={t.settings.lastName}
            autoComplete="family-name"
            error={errors.lastName?.message}
            {...register("lastName")}
          />
        </div>
      ) : (
        <FormInput
          label={t.settings.displayName}
          value={settings.name ?? t.common.notAvailable}
          readOnly
          disabled
          description={t.settings.profileReadOnly}
        />
      )}

      <FormInput
        label={t.settings.email}
        value={settings.email}
        readOnly
        disabled
        description={settings.authProvider === "oauth" ? t.settings.emailReadOnly : undefined}
      />

      {save.isError ? <FormError>{save.error.message}</FormError> : null}

      {settings.canEditProfile ? (
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!isDirty} loading={save.isPending}>
            {save.isPending ? t.common.saving : t.common.save}
          </Button>
          {saved ? (
            <span aria-live="polite" className="text-sm text-primary">
              {saved}
            </span>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
