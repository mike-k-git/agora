"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormInput } from "@/components/ui/form-field";
import { login } from "@/lib/auth/actions";
import { loginSchema, type LoginInput } from "@/lib/auth/schemas";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

const DEMO_PASSWORD = "demo1234";

const DEMO_ACCOUNTS = [
  { email: "admin@agora.test", role: t.auth.demoRoleAdmin },
  { email: "owner@agora.test", role: t.auth.demoRoleOwner },
  { email: "tenant@agora.test", role: t.auth.demoRoleTenant },
  // Two units in one building. Listed because it is the only way to reach that
  // case in the demo, and it is the case most of the identity model exists for.
  { email: "marc@agora.test", role: t.auth.demoRoleMultiUnit },
];

/**
 * `demoAccounts` is decided by the page, not read here: the switch lives in a
 * server-only module, and these credentials exist only in the demo store. Shown
 * against a real backend they would be an invitation to try four passwords on
 * a live sign-in form, and every one of them would fail.
 */
export function LoginForm({ demoAccounts = false }: { demoAccounts?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  async function onSubmit(values: LoginInput) {
    setFormError(null);
    const result = await login(values);

    if (!result.ok) {
      setFormError(result.message);
      return;
    }

    // Fix on issue #226 [FRONT] Keep the sign-in redirect on our own site
    const safeNext = (next: string | null) : string => {
      if (!next) return routes.dashboard;
      try {
        const url = new URL(next, window.location.origin);
        if (!url.origin || url.origin === window.location.origin) {
          return url.pathname + url.search + url.hash;
        }
      } catch {}
      return routes.dashboard;
    };

    const next = searchParams.get("next");
    router.replace(safeNext(next));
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
            {DEMO_ACCOUNTS.map((account) => (
              <li key={account.email}>
                <button
                  type="button"
                  onClick={() => fillDemo(account.email)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <span className="font-mono text-xs">{account.email}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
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
