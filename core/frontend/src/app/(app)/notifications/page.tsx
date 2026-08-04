"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCheck } from "lucide-react";

import { NotificationItem } from "@/components/notifications/notification-item";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { api, queryKeys } from "@/lib/api/client";
import { fill, t } from "@/lib/i18n";

export default function NotificationsPage() {
  const queryClient = useQueryClient();

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: api.getNotifications,
  });

  const markAllRead = useMutation({
    // `null` means "every visible notification" on the server.
    mutationFn: () => api.markNotificationsRead(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.notifications, updated);
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
  });

  const unreadCount = data?.filter((n) => !n.read).length ?? 0;

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader
        title={t.notifications.title}
        description={t.notifications.subtitle}
        actions={
          unreadCount > 0 ? (
            <Button
              variant="outline"
              loading={markAllRead.isPending}
              onClick={() => markAllRead.mutate()}
            >
              <CheckCheck aria-hidden />
              {t.notifications.markAllRead}
            </Button>
          ) : null
        }
      />

      {unreadCount > 0 ? (
        <p aria-live="polite" className="mt-4 text-sm text-muted-foreground">
          {fill(t.notifications.unreadCount, { count: unreadCount })}
        </p>
      ) : null}

      <div className="mt-4">
        {isPending ? <LoadingState rows={4} /> : null}
        {isError ? <ErrorState message={error.message} onRetry={() => refetch()} /> : null}
        {data?.length === 0 ? <EmptyState title={t.notifications.empty} /> : null}

        {data && data.length > 0 ? (
          <div className="flex flex-col gap-3">
            {data.map((notification) => (
              <NotificationItem key={notification.id} notification={notification} />
            ))}
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}
