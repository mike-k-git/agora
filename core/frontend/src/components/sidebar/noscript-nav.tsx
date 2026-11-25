"use client";

import { managementNavFor, navFor } from "@/config/nav";
import { useAuth } from "@/context/auth-context";
import { isDemoOnlyPath } from "@/lib/demo-only";
import { useT } from "@/lib/i18n/provider";

/**
 * The sidebar's links for a narrow screen with JavaScript off.
 *
 * Below the desktop width the sidebar is a panel the menu button slides in, and
 * that button is JavaScript. Without it a phone would show no way between pages
 * but the links inside them. Inside `<noscript>` this row exists only then: a
 * browser running JavaScript never shows it, and the slide-in panel stays as it
 * is. Plain anchors, since there is no client router to hand them to.
 */
export function NoScriptNav() {
  const t = useT();
  const { panel, demoData } = useAuth();
  const items = [
    ...navFor(panel, t).filter((item) => demoData || !isDemoOnlyPath(item.href)),
    ...managementNavFor(panel, t),
  ];

  return (
    <noscript>
      <nav
        aria-label={panel === "admin" ? t.panel.admin : t.panel.resident}
        className="flex flex-wrap gap-1 border-b border-border px-4 py-2 lg:hidden"
      >
        {items.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className="rounded-lg px-2.5 py-1.5 text-sm text-foreground/80 hover:bg-muted"
          >
            {item.name}
          </a>
        ))}
      </nav>
    </noscript>
  );
}
