"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { FormError, FormInput } from "@/components/ui/form-field";
import { claimInvite } from "@/lib/auth/client-actions";
import { claimInviteSchema, type ClaimInviteInput } from "@/lib/auth/schemas";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/**
 * Accepts an invitation from the welcome page.
 *
 * The code arrives two ways and both end here: pasted by hand, or carried in
 * `?invite=` by the link an administrator sent. The link is not claimed on
 * sight — it fills the field and waits for the person to press the button, so
 * that opening a link never silently joins somebody to a building.
 *
 * On success the session cookie has been rewritten with the building that was
 * just granted, so the app is reachable and `refresh()` is what lets the server
 * see the new cookie.
 */
export function ClaimInviteForm() {
  const t = useT();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useLocalizedForm<ClaimInviteInput>({
    resolver: zodResolver(claimInviteSchema(t)),
    defaultValues: { token: "" },
  });

  const fromLink = searchParams.get("invite");
  useEffect(() => {
    if (fromLink) setValue("token", fromLink);
  }, [fromLink, setValue]);

  async function onSubmit(values: ClaimInviteInput) {
    setFormError(null);
    const result = await claimInvite(values);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }

    router.replace(routes.dashboard);
    router.refresh();
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      className="flex flex-col items-start gap-3"
    >
      <FormInput
        label={t.auth.claimLabel}
        placeholder={t.auth.claimPlaceholder}
        autoComplete="off"
        spellCheck={false}
        className="font-mono"
        error={errors.token?.message}
        {...register("token")}
      />

      {formError ? <FormError>{formError}</FormError> : null}

      <Button type="submit" size="sm" loading={isSubmitting}>
        {isSubmitting ? t.auth.claimWorking : t.auth.claimAction}
      </Button>
    </form>
  );
}
