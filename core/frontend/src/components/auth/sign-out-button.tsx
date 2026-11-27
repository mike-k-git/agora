"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { logout } from "@/lib/auth/client-actions";
import { browserStorage, forgetAllBallots } from "@/lib/ballot-memory";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

/**
 * Sign-out on its own, for pages outside the app shell.
 *
 * The shell's header has its own, wired to the query cache it owns. The welcome
 * page has neither a header nor a cache, and it is the one page where being
 * unable to sign out would trap someone: everything else redirects there, so
 * without this the only way out is clearing a cookie by hand.
 */
export function SignOutButton() {
  const t = useT();
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function onSignOut() {
    setPending(true);
    // How this account voted must not outlive the attempt to leave, on a shared
    // computer, even when the sign-out itself fails.
    forgetAllBallots(browserStorage());
    const result = await logout();
    // Refused or failed: stay. After nginx's 429 the user is surely still
    // signed in; after a lost response, logout may already have revoked the
    // session in Core, so staying is a best guess.
    if (!result.ok) {
      setPending(false);
      return;
    }
    router.replace(routes.login);
    router.refresh();
  }

  return (
    <Button variant="outline" size="sm" onClick={onSignOut} disabled={pending}>
      {t.auth.welcomeSignOut}
    </Button>
  );
}
