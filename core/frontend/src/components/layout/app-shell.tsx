"use client";

import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { AppHeader } from "@/components/layout/app-header";
import { SessionRefresh } from "@/components/layout/session-refresh";
import { NoScriptNav } from "@/components/sidebar/noscript-nav";
import { Sidebar } from "@/components/sidebar/sidebar";
import { Button } from "@/components/ui/button";

import { SiteFooter } from "@/components/layout/site-footer";
import { useT } from "@/lib/i18n/provider";

export function AppShell({ children }: { children: ReactNode }) {
  const t = useT();
  // The drawer closes from the links themselves (`onNavigate`) rather than by
  // watching the pathname, so no effect is needed.
  const [navOpen, setNavOpen] = useState(false);

  return (
    // Exactly one viewport tall, and the shell itself never scrolls: `<main>`
    // and the sidebar nav own their own scrolling. Without the fixed height the
    // sidebar grows to the page height and scrolls away with the content.
    <div className="flex h-dvh overflow-hidden">
      <SessionRefresh />

      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        {t.nav.skipToContent}
      </a>

      <div className="hidden lg:block">
        <Sidebar />
      </div>

      {navOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label={t.common.cancel}
            onClick={() => setNavOpen(false)}
            className="absolute inset-0 bg-foreground/30 backdrop-blur-[1px]"
          />
          <div className="relative h-full w-64 shadow-xl">
            <Sidebar onNavigate={() => setNavOpen(false)} />
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setNavOpen(false)}
              aria-label={t.common.cancel}
              className="absolute top-3 right-2"
            >
              <X className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader onOpenNav={() => setNavOpen(true)} />
        <NoScriptNav />
        <main id="main" className="min-h-0 flex-1 overflow-y-auto">
          {/* At least as tall as `<main>`, so on a short page the footer sits at the
              bottom of the screen instead of right under the content. */}
          <div className="flex min-h-full flex-col">
            <div className="flex-1">{children}</div>
            <SiteFooter languageSwitcher={false} />
          </div>
        </main>
      </div>
    </div>
  );
}
