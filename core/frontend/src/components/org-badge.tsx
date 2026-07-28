"use client";

import { Building2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/context/auth-context";
import type { OrgRef } from "@/lib/api/types";
import { cn } from "@/lib/utils";

/**
 * Says which building a record belongs to — and says nothing when that is
 * already obvious.
 *
 * The decision lives here rather than at every call site. When one building is
 * selected, every record on screen is from it and the badge would be noise on
 * every card in the app; when the viewer has selected all of them, the badge is
 * the only thing keeping three buildings' records from reading as one pile.
 * Cards render it unconditionally and let it decide.
 */
export function OrgBadge({ org, className }: { org: OrgRef; className?: string }) {
  const { org: active } = useAuth();
  if (active !== null) return null;

  return (
    <Badge variant="outline" className={cn("gap-1 font-normal", className)}>
      <Building2 className="size-3 text-muted-foreground" aria-hidden />
      {org.name}
    </Badge>
  );
}
