"use client";

import type { ComponentProps } from "react";

import { useAuth } from "@/context/auth-context";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Native `<select>` has no shadcn primitive here; keep the styling in one place. */
export const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none dark:bg-input/30";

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
  const { scope } = useAuth();
  const listed = [...scope].sort((a, b) => a.orgName.localeCompare(b.orgName));

  return (
    <select className={cn(SELECT_CLASS, className)} {...props}>
      <option value="">{t.organization.choose}</option>
      {listed.map((membership) => (
        <option key={membership.orgId} value={membership.orgId}>
          {membership.orgName}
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
