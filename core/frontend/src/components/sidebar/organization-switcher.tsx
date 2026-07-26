"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Building2, Check, ChevronsUpDown, ShieldCheck } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/context/auth-context";
import { setActiveOrganization } from "@/lib/auth/actions";
import type { OrgMembership } from "@/lib/api/types";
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

/** The building name, styled to stand apart from the Agora wordmark above it. */
function ActiveBuilding({ membership }: { membership: OrgMembership }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Building2 className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm leading-tight font-semibold text-primary">
          {membership.orgName}
        </span>
        <span className="block truncate text-xs leading-tight text-muted-foreground">
          {roleLabel(membership)}
          {membership.isAdmin ? t.organization.adminSuffix : ""}
        </span>
      </span>
    </span>
  );
}

export function OrganizationSwitcher() {
  const { session } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active =
    session.memberships.find((m) => m.orgId === session.orgId) ?? session.memberships[0];
  const canSwitch = session.memberships.length > 1;

  // Session order is join order; the list reads better alphabetically.
  const listed = [...session.memberships].sort((a, b) =>
    a.orgName.localeCompare(b.orgName),
  );

  async function onSelect(orgId: string) {
    if (orgId === session.orgId || pending) return;

    setPending(true);
    setError(null);
    const result = await setActiveOrganization(orgId);

    if (!result.ok) {
      setError(result.message);
      setPending(false);
      return;
    }

    // Every cached query belongs to the building we just left — keeping any of
    // it would show the previous building's motions under the new name.
    queryClient.clear();
    router.refresh();
    setPending(false);
  }

  const surface = cn(
    "w-full rounded-lg border border-sidebar-border bg-card px-2.5 py-2 transition-colors",
    pending && "opacity-60",
  );

  if (!canSwitch) {
    return (
      <div className={surface} aria-label={t.organization.label}>
        <ActiveBuilding membership={active} />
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
          <ActiveBuilding membership={active} />
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t.organization.yourBuildings}</DropdownMenuLabel>
            {listed.map((membership) => {
              const isActive = membership.orgId === session.orgId;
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
