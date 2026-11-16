"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormInput } from "@/components/ui/form-field";
import { login } from "@/lib/auth/client-actions";
import { safeLoginRedirect, withFragment } from "@/lib/auth/redirect";
import { loginSchema, type LoginInput } from "@/lib/auth/schemas";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

const DEMO_PASSWORD = "demo1234";

const demoAccountsList = (t: Dictionary) => [
  { email: "admin@agora.test", role: t.auth.demoRoleAdmin },
  { email: "owner@agora.test", role: t.auth.demoRoleOwner },
  { email: "tenant@agora.test", role: t.auth.demoRoleTenant },
  // Two units in one building. Listed because it is the only way to reach that
  // case in the demo, and it is the case most of the identity model exists for.
  { email: "marc@agora.test", role: t.auth.demoRoleMultiUnit },
  { email: "newcomer@agora.test", role: t.auth.demoRoleNewcomer },
];

/**
 * `demoAccounts` is decided by the page, not read here: the switch lives in a
 * server-only module, and these credentials exist only in the demo store. Shown
 * against a real backend they would be an invitation to try four passwords on
 * a live sign-in form, and every one of them would fail.
 */
export function LoginForm({ demoAccounts = false }: { demoAccounts?: boolean }) {
  const t = useT();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useLocalizedForm<LoginInput>({
    resolver: zodResolver(loginSchema(t)),
    defaultValues: { email: "", password: "" },
  });

  async function onSubmit(values: LoginInput) {
    setFormError(null);
    const result = await login(values);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }

    const next = withFragment(searchParams.get("next"), window.location.hash);
    router.replace(safeLoginRedirect(next, window.location.origin));
    router.refresh();
  }

  function fillDemo(email: string) {
    setValue("email", email, { shouldValidate: true });
    setValue("password", DEMO_PASSWORD, { shouldValidate: true });
  }

  return (
    <div className="flex flex-col gap-6">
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
          label={t.auth.password}
          type="password"
          autoComplete="current-password"
          placeholder={t.auth.passwordPlaceholder}
          error={errors.password?.message}
          {...register("password")}
        />

        <FormError>{formError}</FormError>

        <Button type="submit" size="lg" loading={isSubmitting}>
          {isSubmitting ? t.auth.signingIn : t.auth.signIn}
        </Button>
      </form>

      {demoAccounts ? (
        <Card>
          <p className="text-sm font-medium">{t.auth.demoAccountsTitle}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t.auth.demoAccountsHint}
          </p>
          <ul className="mt-3 flex flex-col gap-1">
            {demoAccountsList(t).map((account) => (
              <li key={account.email}>
                <button
                  type="button"
                  onClick={() => fillDemo(account.email)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-3 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <span className="font-mono text-xs">{account.email}</span>
                  <span className="text-xs text-muted-foreground">
                    {account.role}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
