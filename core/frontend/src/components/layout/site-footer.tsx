"use client";

import Link from "next/link";

import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

/**
 * Under the public pages, the welcome and join pages, and the signed-in shell's
 * scrolling content.
 */
export function SiteFooter({
  className,
  languageSwitcher = true,
}: {
  className?: string;
  /** Off in the signed-in shell, whose header already has one. */
  languageSwitcher?: boolean;
}) {
  const t = useT();
  return (
    <footer className={`mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 ${className}`}>
      <nav
        aria-label={t.legal.footerLabel}
        className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
      >
        <Link href={routes.privacy} className="hover:text-foreground">
          {t.legal.privacyTitle}
        </Link>
        <Link href={routes.terms} className="hover:text-foreground">
          {t.legal.termsTitle}
        </Link>
        <Link href={routes.verify} className="hover:text-foreground">
          {t.receiptCheck.title}
        </Link>
        {languageSwitcher ? <LanguageSwitcher /> : null}
      </nav>
      <p className="mt-2 text-xs text-muted-foreground">{t.legal.prototypeNotice}</p>
    </footer>
  );
}
