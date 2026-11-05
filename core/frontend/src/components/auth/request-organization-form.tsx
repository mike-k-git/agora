"use client";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { FormError, FormInput } from "@/components/ui/form-field";
import { requestOrganization } from "@/lib/auth/client-actions";
import {
  organizationRequestFormSchema,
  type OrganizationRequestFormValues,
  type OrganizationStatusView,
} from "@/lib/schemas/organization-request";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/** Asks for a new building. What happens next is the parent's to show. */
export function RequestOrganizationForm({
  onSettled,
}: {
  /**
   * Called after a success and after a failure: a refused call may still have
   * run (see `safe`), so the list is worth reading either way.
   */
  onSettled: (created: OrganizationStatusView | null) => void;
}) {
  const t = useT();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useLocalizedForm<OrganizationRequestFormValues>({
    resolver: zodResolver(organizationRequestFormSchema(t)),
    defaultValues: { name: "", address: "" },
  });

  async function onSubmit(values: OrganizationRequestFormValues) {
    setFormError(null);
    const result = await requestOrganization(values);
    if (!result.ok) {
      setFormError(result.message);
      onSettled(null);
      return;
    }

    reset();
    onSettled(result.request);
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      className="flex w-full flex-col items-start gap-3"
    >
      <FormInput
        label={t.auth.requestOrgName}
        autoComplete="off"
        error={errors.name?.message}
        {...register("name")}
      />
      <FormInput
        label={t.auth.requestOrgAddress}
        autoComplete="off"
        error={errors.address?.message}
        {...register("address")}
      />

      {formError ? <FormError>{formError}</FormError> : null}

      <Button type="submit" size="sm" loading={isSubmitting}>
        {isSubmitting ? t.auth.requestOrgWorking : t.auth.requestOrgAction}
      </Button>
    </form>
  );
}
