"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormCheckbox, FormError, FormInput } from "@/components/ui/form-field";
import { register as registerAccount } from "@/lib/auth/client-actions";
import { registerSchema, type RegisterInput } from "@/lib/auth/schemas";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

/**
 * Creating an account does not sign anyone in.
 *
 * The account exists with no building attached, so there is nowhere to go: the
 * form ends on a panel saying what has to happen next rather than redirecting
 * into a shell with nothing in it. That is a property of the product, not a
 * gap — see `docs/BACKEND-CONTRACT.md` §1.4.
 */
export function RegisterForm() {
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      email: "",
      password: "",
      passwordConfirmation: "",
      inviteCode: "",
      acceptLegal: false,
    },
  });

  async function onSubmit(values: RegisterInput) {
    setFormError(null);
    const result = await registerAccount(values);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }

    setCreated(true);
  }

  if (created) {
    return (
      <Card variant="subtle" className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">{t.auth.registerDoneTitle}</p>
        </div>
        <p className="text-sm text-muted-foreground text-pretty">
          {t.auth.registerDoneBody}
        </p>
        <Button
          size="sm"
          className="self-start"
          render={<Link href={routes.login} />}
        >
          {t.auth.registerDoneAction}
        </Button>
      </Card>
    );
  }

  return (
    <form method="post" onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
      <FormInput
        label={t.auth.email}
        type="email"
        autoComplete="email"
        placeholder={t.auth.emailPlaceholder}
        error={errors.email?.message}
        {...register("email")}
      />

      <FormInput
        label={t.auth.newPassword}
        type="password"
        // `new-password` and not `current-password`: it is what tells a password
        // manager to offer a generated one instead of filling an existing one.
        autoComplete="new-password"
        placeholder={t.auth.passwordPlaceholder}
        description={t.auth.newPasswordHint}
        error={errors.password?.message}
        {...register("password")}
      />

      <FormInput
        label={t.auth.passwordConfirmation}
        type="password"
        autoComplete="new-password"
        placeholder={t.auth.passwordPlaceholder}
        error={errors.passwordConfirmation?.message}
        {...register("passwordConfirmation")}
      />

      <FormInput
        label={
          <span className="flex items-baseline gap-2">
            {t.auth.inviteCode}
            <span className="text-xs font-normal text-muted-foreground">
              {t.auth.inviteCodeOptional}
            </span>
          </span>
        }
        autoComplete="off"
        description={t.auth.inviteCodeHint}
        error={errors.inviteCode?.message}
        {...register("inviteCode")}
      />

      <FormCheckbox
        label={
          <>
            {t.auth.acceptLegalBefore}
            {/* A new tab, so reading the text does not throw away what has
                been typed into the form. */}
            <Link href={routes.terms} target="_blank" className="underline underline-offset-2">
              {t.auth.acceptLegalTerms}
            </Link>
            {t.auth.acceptLegalBetween}
            <Link href={routes.privacy} target="_blank" className="underline underline-offset-2">
              {t.auth.acceptLegalPrivacy}
            </Link>
            {t.auth.acceptLegalAfter}
          </>
        }
        error={errors.acceptLegal?.message}
        {...register("acceptLegal")}
      />

      <FormError>{formError}</FormError>

      <Button type="submit" size="lg" loading={isSubmitting}>
        {isSubmitting ? t.auth.creatingAccount : t.auth.createAccount}
      </Button>
    </form>
  );
}
