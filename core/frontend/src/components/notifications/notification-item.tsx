"use client";

import { NotificationTypeBadge } from "@/components/badges";
import {
  RecordBody,
  RecordCard,
  RecordMeta,
  RecordTitle,
} from "@/components/record-card";
import { OrgBadge } from "@/components/org-badge";
import { RelativeTime } from "@/components/relative-time";
import type { AppNotification } from "@/lib/api/types";
import { useT } from "@/lib/i18n/provider";

export function NotificationItem({
  notification,
  className,
}: {
  notification: AppNotification;
  className?: string;
}) {
  const t = useT();
  return (
    <RecordCard
      // A notice with nowhere to go is still a notice; it just is not a link.
      href={notification.href ?? undefined}
      tone={notification.read ? "default" : "accent"}
      className={className}
    >
      <RecordMeta>
        <OrgBadge org={notification.org} />
        <NotificationTypeBadge type={notification.type} />
        {!notification.read ? (
          <span className="flex items-center gap-1.5 font-medium text-primary">
            <span className="size-1.5 rounded-full bg-primary" aria-hidden />
            {t.notifications.unread}
          </span>
        ) : null}
        <RelativeTime
          iso={notification.createdAt}
          className="ml-auto text-muted-foreground"
        />
      </RecordMeta>

      <RecordTitle className="mt-2 text-sm wrap-anywhere">{notification.title}</RecordTitle>

      <RecordBody className="wrap-anywhere">{notification.body}</RecordBody>
    </RecordCard>
  );
}
