"use client";

import { Building2, Check, ChevronsUpDown, LayoutGrid, ShieldCheck } from "lucide-react";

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
import { setActiveOrganization } from "@/lib/auth/actions";
import { ALL_BUILDINGS, type OrgMembership } from "@/lib/api/types";
import { fill, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** "Owner · 3B" / "Tenant · 1B" / "No unit assigned". */
function roleLabel(membership: OrgMembership): string {
  if (membership.unitRole === "OWNER") {
    return fill(t.organization.roleOwner, { unit: membership.unit ?? "" });
  }
  if (membership.unitRole === "TENANT") {
    return fill(t.organization.roleTenant, { unit: membership.unit ?? "" });
  }
  return t.organization.roleNoUnit;
}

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
  const Icon = membership ? Building2 : LayoutGrid;

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm leading-tight font-semibold text-primary">
          {membership ? membership.orgName : t.organization.allBuildings}
        </span>
        <span className="block truncate text-xs leading-tight text-muted-foreground">
          {membership
            ? `${roleLabel(membership)}${membership.isAdmin ? t.organization.adminSuffix : ""}`
            : fill(t.organization.allBuildingsCount, { count })}
        </span>
      </span>
    </span>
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
  const { session, org: active, scope } = useAuth();
  const { pending, error, run } = useScopeSwitch();

  // Nothing to choose between: one building, and no aggregate worth offering.
  const canSwitch = scope.length > 1;

  // Session order is join order; the list reads better alphabetically.
  const listed = [...scope].sort((a, b) => a.orgName.localeCompare(b.orgName));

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
      <div className={surface} aria-label={t.organization.label}>
        <ActiveBuilding membership={active} count={scope.length} />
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
            "focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 focus-visible:outline-none",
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
                      {membership.orgName}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {membership.orgAddress}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                      {membership.isAdmin ? (
                        <ShieldCheck className="size-3 text-primary" aria-hidden />
                      ) : null}
                      {roleLabel(membership)}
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
    </div>
  );
}
