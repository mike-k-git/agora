"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { OrganizationSwitcher } from "@/components/sidebar/organization-switcher";
import { PanelSwitch } from "@/components/sidebar/panel-switch";
import { managementNavFor, navFor, type NavItem } from "@/config/nav";
import { useAuth } from "@/context/auth-context";
import { isDemoOnlyPath } from "@/lib/demo-only";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SidebarLink({
  item,
  active,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors",
        "focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-sidebar-ring/50 focus-visible:outline-none",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{item.name}</span>
    </Link>
  );
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const t = useT();
  const { panel, demoData } = useAuth();
  const pathname = usePathname();
  const managementNav = managementNavFor(panel, t);

  return (
    <div className="flex h-full w-64 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar">
      {/* Product wordmark — identifies the app, never the building. */}
      <Link
        href={routes.dashboard}
        onClick={onNavigate}
        className="shrink-0 px-4 pt-4 pb-3 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-sidebar-ring/50 focus-visible:outline-none"
      >
        <span className="font-heading text-sm leading-tight font-semibold">
          {t.common.appName}
        </span>
      </Link>

      {/* The building is a separate, switchable control below the wordmark. */}
      <div className="shrink-0 px-2.5 pb-3">
        <OrganizationSwitcher />
      </div>

      {/* `min-h-0` lets this flex child shrink below its content so the
          overflow scrolls here instead of stretching the sidebar. */}
      <nav
        aria-label={panel === "admin" ? t.panel.admin : t.panel.resident}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2.5"
      >
        {navFor(panel, t)
          .filter((item) => demoData || !isDemoOnlyPath(item.href))
          .map((item) => (
          <SidebarLink
            key={item.href}
            item={item}
            active={isActive(pathname, item.href)}
            onNavigate={onNavigate}
          />
        ))}
      </nav>

      {/* `empty:hidden`: a resident who cannot switch panel has neither child,
          and an empty block would still draw its border. */}
      <div
        className={cn(
          "flex shrink-0 flex-col gap-3 border-t border-sidebar-border px-2.5 py-3 empty:hidden",
        )}
      >
        {/* Changing panel changes what the app is, so it sits with the other
            scope control rather than among the destinations. */}
        <PanelSwitch onNavigate={onNavigate} />

        {managementNav.length > 0 ? (
          <nav aria-label={t.nav.management} className="flex flex-col gap-0.5">
            {managementNav.map((item) => (
              <SidebarLink
                key={item.href}
                item={item}
                active={isActive(pathname, item.href)}
                onNavigate={onNavigate}
              />
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  );
}
