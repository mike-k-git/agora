"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormInput } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import { refreshAccess } from "@/lib/auth/client-actions";
import type { OrganizationSettingsView } from "@/lib/schemas/organization-settings";
import { updateBuildingSchema, type UpdateBuildingValues } from "@/lib/schemas/resident";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/**
 * Renames a building, or corrects where it is.
 *
 * An emptied address is sent as null rather than as "", so clearing a wrong
 * address actually clears it: Core's column is nullable, and an empty string
 * would be a different and worse value.
 */
export function OrganizationDetailsForm({
  organization,
}: {
  organization: OrganizationSettingsView;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const router = useRouter();
  /** Saved upstream, but the session could not be re-read to show it. */
  const [stale, setStale] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useLocalizedForm<UpdateBuildingValues>({
    resolver: zodResolver(updateBuildingSchema(t)),
    values: {
      orgId: organization.orgId,
      name: organization.name,
      address: organization.address ?? "",
    },
  });

  const save = useMutation({
    mutationFn: (values: UpdateBuildingValues) =>
      api.updateBuilding({
        orgId: values.orgId,
        name: values.name,
        address: values.address?.trim() ? values.address : null,
      }),
    onSuccess: async () => {
      setStale(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.estate });

      // The switcher, the page headings and every building label read the name
      // from the session, which is a cookie written at sign-in and not a query.
      // So a new one has to be issued and the server tree re-rendered with it,
      // or the rename is visible on this page and nowhere else.
      const refreshed = await refreshAccess();
      router.refresh();

      // The building was renamed either way. What failed is re-reading the
      // session, so the page says that rather than showing a plain success.
      if (!refreshed.ok) setStale(refreshed.message ?? null);
    },
  });

  return (
    <Card
      render={
        <form
          noValidate
          onSubmit={handleSubmit((values) => save.mutate(values))}
        />
      }
      padding="lg"
      className="flex flex-col gap-4"
    >
      <FormInput
        label={t.organizationSettings.name}
        error={errors.name?.message}
        {...register("name")}
      />
      <FormInput
        label={t.organizationSettings.address}
        description={t.organizationSettings.addressHint}
        error={errors.address?.message}
        {...register("address")}
      />

      {save.isError ? <FormError>{save.error.message}</FormError> : null}
      {stale ? (
        <FormError>
          {t.organizationSettings.savedNotShown} {stale}
        </FormError>
      ) : null}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!isDirty} loading={save.isPending}>
          {save.isPending ? t.common.saving : t.common.save}
        </Button>
        {save.isSuccess && !stale ? (
          <span aria-live="polite" className="text-sm text-primary">
            {t.organizationSettings.saved}
          </span>
        ) : null}
      </div>
    </Card>
  );
}
