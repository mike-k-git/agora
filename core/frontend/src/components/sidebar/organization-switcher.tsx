"use client";

import { Building2, Check, ChevronsUpDown, DoorOpen, LayoutGrid, ShieldCheck } from "lucide-react";

import { useScopeSwitch } from "@/components/sidebar/scope-switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/context/auth-context";
import { setActiveOrganization, setActiveUnit } from "@/lib/auth/client-actions";
import { ALL_BUILDINGS, type OrgMembership, type UnitMembership } from "@/lib/api/types";
import { buildingLabel, compareBuildings, tenureLabel } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

/**
 * The building name, styled to stand apart from the Agora wordmark above it.
 * `membership` is null in the aggregate scope, which gets its own label rather
 * than an empty slot.
 */
function ActiveBuilding({
  membership,
  count,
}: {
  membership: OrgMembership | null;
  count: number;
}) {
  const t = useT();
  const Icon = membership ? Building2 : LayoutGrid;

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm leading-tight font-semibold text-primary">
          {membership ? buildingLabel(membership, t) : t.organization.allBuildings}
        </span>
        <span className="block truncate text-xs leading-tight text-muted-foreground">
          {membership
            ? `${tenureLabel(membership, t)}${membership.isAdmin ? t.organization.adminSuffix : ""}`
            : fill(t.organization.allBuildingsCount, { count })}
        </span>
      </span>
    </span>
  );
}

/** How one unit reads in a list: `1A — owner`. */
function unitLine(held: UnitMembership, t: Dictionary): string {
  return fill(t.organization.unitLine, {
    unit: held.unit ?? t.common.notAvailable,
    role:
      held.unitRole === "OWNER"
        ? t.units.ownerInline
        : t.units.tenantInline,
  });
}

/**
 * Which unit of the active building the session stands in, and a way to change
 * it.
 *
 * Separate from the building control above because they answer different
 * questions, and because they are not available together: the aggregate scope
 * has no single unit, and a building somebody administers without living in has
 * none either. One unit still renders — knowing where you stand is worth a line
 * even when there is nothing to switch to — but without a menu, because a menu
 * with one item is a control that does nothing.
 */
function UnitSwitcher() {
  const t = useT();
  const { session, org } = useAuth();
  const { pending, error, run } = useScopeSwitch();

  const units = org?.units ?? [];
  if (units.length === 0) return null;

  const active = units.find((held) => held.unitId === session.activeUnitId) ?? units[0];

  const surface = cn(
    "w-full rounded-lg border border-sidebar-border bg-card px-2.5 py-2 text-left",
    pending && "opacity-60",
  );

  const line = (
    <span className="flex min-w-0 items-center gap-2">
      <DoorOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs leading-tight text-muted-foreground">
          {t.organization.unitLabel}
        </span>
        <span className="block truncate text-sm leading-tight font-medium">
          {unitLine(active, t)}
        </span>
      </span>
    </span>
  );

  if (units.length === 1) {
    return (
      <div className={surface} aria-label={t.organization.unitLabel}>
        {line}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={pending}
          aria-label={t.organization.switchUnit}
          className={cn(
            surface,
            "flex items-center gap-2 transition-colors hover:border-primary/40",
            "focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-sidebar-ring/50 focus-visible:outline-none",
          )}
        >
          {line}
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" className="w-60">
          {/* The label is a group part in Base UI and throws outside one. */}
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t.organization.yourUnits}</DropdownMenuLabel>
            {units.map((held) => (
              <DropdownMenuItem
                key={held.membershipId}
                // A tenure with no unit id cannot be stood in — there is
                // nothing for a per-unit screen to ask about.
                disabled={!held.unitId}
                onClick={() => {
                  if (held.unitId && held.unitId !== active.unitId) {
                    run(() => setActiveUnit(held.unitId as string));
                  }
                }}
                className="items-center gap-2 py-1.5"
              >
                <Check
                  aria-hidden
                  className={cn("shrink-0", held.unitId !== active.unitId && "invisible")}
                />
                <span className="min-w-0 flex-1 truncate text-sm">{unitLine(held, t)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {error ? (
        <p role="alert" className="px-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Chooses what the app is scoped to: one building, or all of them at once.
 *
 * The list holds only the buildings that mean something in the current panel —
 * administering one building and renting in another are separate lives, and
 * mixing them here is what would make the panels leaky.
 */
export function OrganizationSwitcher() {
  const t = useT();
  const { session, org: active, scope } = useAuth();
  const { pending, error, run } = useScopeSwitch();

  // Nothing to choose between: one building, and no aggregate worth offering.
  const canSwitch = scope.length > 1;

  // Session order is join order; the list reads better alphabetically.
  const listed = [...scope].sort(compareBuildings);

  function onSelect(orgId: string) {
    if (orgId === session.activeOrgId) return;
    run(() => setActiveOrganization(orgId));
  }

  const surface = cn(
    "w-full rounded-lg border border-sidebar-border bg-card px-2.5 py-2 transition-colors",
    pending && "opacity-60",
  );

  if (!canSwitch) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className={surface} aria-label={t.organization.label}>
          <ActiveBuilding membership={active} count={scope.length} />
        </div>
        <UnitSwitcher />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={pending}
          aria-label={t.organization.switch}
          className={cn(
            surface,
            "flex items-center gap-2 text-left hover:border-primary/40",
            "focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-sidebar-ring/50 focus-visible:outline-none",
          )}
        >
          <ActiveBuilding membership={active} count={scope.length} />
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => onSelect(ALL_BUILDINGS)}
              className="items-start gap-2 py-1.5"
            >
              <Check
                aria-hidden
                className={cn("mt-0.5 shrink-0", active !== null && "invisible")}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {t.organization.allBuildings}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {t.organization.allBuildingsHint}
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuLabel>{t.organization.yourBuildings}</DropdownMenuLabel>
            {listed.map((membership) => {
              const isActive = membership.orgId === session.activeOrgId;
              return (
                <DropdownMenuItem
                  key={membership.orgId}
                  onClick={() => onSelect(membership.orgId)}
                  className="items-start gap-2 py-1.5"
                >
                  <Check
                    aria-hidden
                    className={cn("mt-0.5 shrink-0", !isActive && "invisible")}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {buildingLabel(membership, t)}
                    </span>
                    {/* Omitted rather than rendered empty: an address line with
                        nothing in it leaves a gap that reads as a layout fault. */}
                    {membership.orgAddress ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {membership.orgAddress}
                      </span>
                    ) : null}
                    <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                      {membership.isAdmin ? (
                        <ShieldCheck className="size-3 text-primary" aria-hidden />
                      ) : null}
                      {tenureLabel(membership, t)}
                    </span>
                  </span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {error ? (
        <p role="alert" className="px-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <UnitSwitcher />
    </div>
  );
}
