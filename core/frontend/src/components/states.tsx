import type { ReactNode } from "react";
import { AlertTriangle, Inbox, type LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** Card-shaped placeholders that match the density of the real list. */
export function LoadingState({
  rows = 3,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn("flex flex-col gap-3", className)}
    >
      <span className="sr-only">{t.common.loading}</span>
      {Array.from({ length: rows }).map((_, index) => (
        <Card key={index} padding="lg">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="mt-3 h-3 w-1/3" />
          <Skeleton className="mt-4 h-3 w-full" />
        </Card>
      ))}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  className,
}: {
  message?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <Card
      role="alert"
      variant="destructive"
      className={cn("flex flex-col items-start gap-3 p-5", className)}
    >
      <div className="flex items-center gap-2 text-destructive">
        <AlertTriangle className="size-4" aria-hidden />
        <span className="text-sm font-medium">{t.common.somethingWentWrong}</span>
      </div>
      <p className="text-sm text-muted-foreground">{message ?? t.errors.loadFailed}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t.common.retry}
        </Button>
      ) : null}
    </Card>
  );
}

/**
 * Nothing to show, said in one place.
 *
 * `title` is deliberately quiet rather than a bold heading: every message the
 * app passes in is a full sentence ("No motions are open for your unit right
 * now."), and sentences set in semibold read as an error. If empty states
 * should ever speak up, that is this one class, changed once.
 *
 * `icon` defaults to the generic empty tray. Override it when a screen has a
 * better symbol for its own kind of nothing.
 */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <Card
      variant="dashed"
      className={cn(
        "flex flex-col items-center gap-3 px-6 py-12 text-center",
        className,
      )}
    >
      <Icon className="size-6 text-muted-foreground" aria-hidden />

      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-sm text-muted-foreground">{title}</p>
        {description ? (
          <p className="text-xs text-muted-foreground/80 text-pretty">
            {description}
          </p>
        ) : null}
      </div>

      {action}
    </Card>
  );
}
