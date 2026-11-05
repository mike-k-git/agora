import type { LucideIcon } from "lucide-react";
import {
  BookText,
  LayoutDashboard,
  Lightbulb,
  MessageCircle,
  Settings,
  Users,
  Vote,
} from "lucide-react";

import type { Panel } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import type { Dictionary } from "@/lib/i18n";

export type NavItem = {
  name: string;
  href: string;
  icon: LucideIcon;
};

/**
 * Navigation is per panel rather than per right.
 *
 * The previous shape — one list with an `adminOnly` flag — could only add or
 * remove an item. What the two panels actually need is the *same* item leading
 * to a different job: Motions is a ballot paper on one side and a register of
 * votes in flight on the other. Two lists say that plainly, and no component
 * has to reason about rights to render a sidebar.
 */
const residentNav = (t: Dictionary): NavItem[] => [
  { name: t.nav.dashboard, href: routes.dashboard, icon: LayoutDashboard },
  { name: t.nav.motions, href: routes.motions, icon: Vote },
  { name: t.nav.bylaws, href: routes.bylaws, icon: BookText },
  { name: t.nav.proposals, href: routes.proposals, icon: Lightbulb },
  { name: t.nav.chat, href: routes.chat, icon: MessageCircle },
  // Residents is deliberately absent here. The directory lists who owns and
  // rents every unit, which a neighbour does not need in order to take part in
  // governance. Restore this line if the building ever gets a resident-to-
  // resident chat, which would need a way to find the person you are writing to:
  // { name: t.nav.units, href: routes.units, icon: Users },
];

const adminNav = (t: Dictionary): NavItem[] => [
  { name: t.nav.dashboard, href: routes.dashboard, icon: LayoutDashboard },
  { name: t.nav.motions, href: routes.motions, icon: Vote },
  { name: t.nav.proposals, href: routes.proposals, icon: Lightbulb },
  { name: t.nav.bylaws, href: routes.bylaws, icon: BookText },
  { name: t.nav.units, href: routes.units, icon: Users },
  { name: t.nav.chat, href: routes.chat, icon: MessageCircle },
];

export function navFor(panel: Panel, t: Dictionary): NavItem[] {
  return panel === "admin" ? adminNav(t) : residentNav(t);
}

/**
 * Managing the building, set apart from the daily work above and pinned to the
 * bottom. A resident manages nothing, so their panel has no such block.
 */
const adminManagementNav = (t: Dictionary): NavItem[] => [
  { name: t.nav.organizationSettings, href: routes.organizationSettings, icon: Settings },
];

export function managementNavFor(panel: Panel, t: Dictionary): NavItem[] {
  return panel === "admin" ? adminManagementNav(t) : [];
}
