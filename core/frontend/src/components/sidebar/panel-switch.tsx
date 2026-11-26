"use client";

import { ArrowLeftRight } from "lucide-react";

import { useScopeSwitch } from "@/components/sidebar/scope-switch";
import { useAuth } from "@/context/auth-context";
import { canUsePanel, type Panel } from "@/lib/api/types";
import { setPanel } from "@/lib/auth/client-actions";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

/**
 * The state behind the panel toggle, shared by the sidebar button and the
 * account menu so the two can never disagree about whether a switch is
 * possible.
 *
 * `available` is false for the majority of people, who only ever live in their
 * building. They should not see a control that leads somewhere they cannot go.
 */
export function usePanelSwitch() {
  const t = useT();
  const { session, panel } = useAuth();
  const { pending, error, run } = useScopeSwitch();

  const target: Panel = panel === "admin" ? "resident" : "admin";

  return {
    target,
    available: canUsePanel(session.memberships, target),
    label: target === "admin" ? t.panel.switchToAdmin : t.panel.switchToResident,
    pending,
    error,
    switchTo: () => run(() => setPanel(target)),
  };
}

/**
 * Sits at the foot of the sidebar, above the personal links: it changes what
 * the whole app is, so it belongs with the other scope control (the building
 * switcher) rather than among the destinations.
 */
export function PanelSwitch({ onNavigate }: { onNavigate?: () => void }) {
  const t = useT();
  const { available, label, pending, error, switchTo } = usePanelSwitch();

  if (!available) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={pending}
        onClick={async () => {
          await switchTo();
          onNavigate?.();
        }}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg border border-sidebar-border px-2.5 py-2 text-sm transition-colors",
          "text-sidebar-foreground/85 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
          "focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-sidebar-ring/50 focus-visible:outline-none",
          pending && "opacity-60",
        )}
      >
        <ArrowLeftRight className="size-4 shrink-0" aria-hidden />
        <span className="truncate">{pending ? t.panel.switching : label}</span>
      </button>

      {error ? (
        <p role="alert" className="px-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
