import type { LucideIcon } from "lucide-react";
import {
  BookText,
  Bell,
  LayoutDashboard,
  Lightbulb,
  MessageCircle,
  Settings,
  ShieldCheck,
  Users,
  Vote,
} from "lucide-react";

import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

export type NavItem = {
  name: string;
  href: string;
  icon: LucideIcon;
  adminOnly?: boolean;
};

/** Primary governance surfaces. */
export const navItems: NavItem[] = [
  { name: t.nav.dashboard, href: routes.dashboard, icon: LayoutDashboard },
  { name: t.nav.motions, href: routes.motions, icon: Vote },
  { name: t.nav.bylaws, href: routes.bylaws, icon: BookText },
  { name: t.nav.proposals, href: routes.proposals, icon: Lightbulb },
  { name: t.nav.residents, href: routes.residents, icon: Users },
  { name: t.nav.chat, href: routes.chat, icon: MessageCircle },
  { name: t.nav.admin, href: routes.admin, icon: ShieldCheck, adminOnly: true },
];

/** Personal surfaces, pinned to the bottom of the sidebar. */
export const secondaryNavItems: NavItem[] = [
  { name: t.nav.notifications, href: routes.notifications, icon: Bell },
  { name: t.nav.settings, href: routes.settings, icon: Settings },
];

export function visibleNavItems(items: NavItem[], isAdmin: boolean): NavItem[] {
  return items.filter((item) => !item.adminOnly || isAdmin);
}
