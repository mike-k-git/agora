import Link from "next/link";

import { NotificationTypeBadge } from "@/components/badges";
import { RelativeTime } from "@/components/relative-time";
import type { AppNotification } from "@/lib/api/types";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function NotificationItem({
  notification,
  className,
}: {
  notification: AppNotification;
  className?: string;
}) {
  const content = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <NotificationTypeBadge type={notification.type} />
        {!notification.read ? (
          <span className="flex items-center gap-1.5 text-xs font-medium text-primary">
            <span className="size-1.5 rounded-full bg-primary" aria-hidden />
            {t.notifications.unread}
          </span>
        ) : null}
        <RelativeTime
          iso={notification.createdAt}
          className="ml-auto text-xs text-muted-foreground"
        />
      </div>
      <p className="mt-2 text-sm leading-snug font-medium text-balance">
        {notification.title}
      </p>
      <p className="mt-1 text-sm text-muted-foreground text-pretty">{notification.body}</p>
    </>
  );

  const shell = cn(
    "block rounded-xl border p-4 transition-colors",
    notification.read ? "border-border bg-card" : "border-primary/30 bg-accent/40",
    className,
  );

  if (!notification.href) {
    return <div className={shell}>{content}</div>;
  }

  return (
    <Link
      href={notification.href}
      className={cn(
        shell,
        "hover:border-primary/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
      )}
    >
      {content}
    </Link>
  );
}
