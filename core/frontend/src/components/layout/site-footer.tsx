import Link from "next/link";

import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

/**
 * On the public pages and the welcome page only. The signed-in shell is one
 * viewport tall and never scrolls, so a footer there would sit below the screen.
 */
export function SiteFooter({className}: {className?: string}) {
  return (
    <footer className={`mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 ${className}`}>
      <nav aria-label={t.legal.footerLabel} className="flex gap-4 text-xs text-muted-foreground">
        <Link href={routes.privacy} className="hover:text-foreground">
          {t.legal.privacyTitle}
        </Link>
        <Link href={routes.terms} className="hover:text-foreground">
          {t.legal.termsTitle}
        </Link>
        <Link href={routes.verify} className="hover:text-foreground">
          {t.receiptCheck.title}
        </Link>
      </nav>
      <p className="mt-2 text-xs text-muted-foreground">{t.legal.prototypeNotice}</p>
    </footer>
  );
}
