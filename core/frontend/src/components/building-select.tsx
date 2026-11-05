"use client";

import type { ComponentProps } from "react";

import { selectClassName } from "@/components/ui/form-field";
import { useAuth } from "@/context/auth-context";
import { buildingLabel, compareBuildings } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

/**
 * Which building a new record belongs to.
 *
 * Creating something is the one action that cannot infer its building from
 * context: a list can span all of them and a record carries its own, but a
 * motion that does not yet exist has to be told. The field appears only when
 * the answer is genuinely open — with one building selected it is already
 * settled, and asking again would be a question with one possible answer.
 */
export function BuildingSelect({ className, ...props }: ComponentProps<"select">) {
  const t = useT();
  const { scope } = useAuth();
  const listed = [...scope].sort(compareBuildings);

  return (
    <select className={cn(selectClassName, className)} {...props}>
      <option value="">{t.organization.choose}</option>
      {listed.map((membership) => (
        <option key={membership.orgId} value={membership.orgId}>
          {buildingLabel(membership, t)}
        </option>
      ))}
    </select>
  );
}

/**
 * Whether the viewer has to be asked at all, and what to start from.
 * With one building selected the answer is that building.
 */
export function useTargetOrg(): { defaultOrgId: string; mustChoose: boolean } {
  const { org } = useAuth();
  return { defaultOrgId: org?.orgId ?? "", mustChoose: org === null };
}
