"use client";

import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { CheckCheck } from "lucide-react";

import { NotificationItem } from "@/components/notifications/notification-item";
import { useNotificationReads } from "@/components/notifications/use-notification-reads";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import { fill } from "@/lib/i18n";
import { notificationListView } from "@/lib/notifications/list-view";
import { useT } from "@/lib/i18n/provider";

export default function NotificationsPage() {
  const t = useT();
  const reads = useNotificationReads();

  const pages = useInfiniteQuery({
    queryKey: queryKeys.notificationPages,
    queryFn: ({ pageParam }) => api.getNotifications(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const { items, empty, canLoadMore } = notificationListView(pages.data?.pages);
  const unread = items.filter((n) => !n.read && !reads.pending.has(n.id));

  // Every unread notice on screen, sent at once in batches of 50, not queued.
  const markAllRead = useMutation({
    mutationFn: () => reads.markAll(unread.map((n) => n.id)),
  });

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader
        title={t.notifications.title}
        description={t.notifications.subtitle}
        actions={
          unread.length > 0 ? (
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

      {unread.length > 0 ? (
        <p aria-live="polite" className="mt-4 text-sm text-muted-foreground">
          {fill(t.notifications.unreadCount, { count: unread.length })}
        </p>
      ) : null}
      {markAllRead.isError ? <FormError className="mt-2">{markAllRead.error.message}</FormError> : null}

      <div className="mt-4">
        {pages.isPending ? <LoadingState rows={4} /> : null}
        {/* Only a failed first page has nothing to show. A later one keeps what is here. */}
        {!pages.data && pages.isError ? (
          <ErrorState error={pages.error} onRetry={() => pages.refetch()} />
        ) : null}
        {empty ? <EmptyState title={t.notifications.empty} /> : null}

        {/* A page can hold nothing in scope and still lead on, so "Load more"
            follows the cursor even while the list is empty. */}
        {pages.data && !empty ? (
          <div className="flex flex-col items-start gap-3">
            {items.length > 0 ? (
              <div className="flex w-full flex-col gap-3">
                {items.map((notification) => (
                  <NotificationItem key={notification.id} notification={notification} />
                ))}
              </div>
            ) : null}
            {pages.isFetchNextPageError ? <FormError>{pages.error?.message}</FormError> : null}
            {canLoadMore ? (
              <Button
                variant="outline"
                size="sm"
                loading={pages.isFetchingNextPage}
                onClick={() => pages.fetchNextPage()}
              >
                {t.notifications.loadMore}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}
